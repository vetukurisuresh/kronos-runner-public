/* KRONOS PRO — synchronized high-DPI chart overlay.
   Layer 1 volume profile, layer 2 per-candle Bid x Ask footprint with auto-LOD,
   layer 3 KRONOS-102M 100-way 60-minute fan, plus the four layer pills.
   Everything is drawn in CSS pixels on a DPR-scaled canvas and re-projected
   from the Lightweight Charts time/price scales every animation frame that the
   visible range, timeframe, symbol or data actually changes. */
"use strict";
(function () {
  const OVL = {
    cv: null, ctx: null, dpr: 1, w: 0, h: 0,
    intel: null, intelSymbol: "", intelAt: 0, loading: false,
    layer: { vp: true, fp: true, f102: true, lines: true, fib: true,
             adr: false, half: false, ha: false },
    fibSig: "",
    seenSymbol: "", sig: "", raf: 0, card: null, fc: null, basis: 0,
    inFlight: null, lastFetch: 0
  };
  const LKEYS = { vp: "kronos.layerVP", fp: "kronos.layerFP", f102: "kronos.layer102", lines: "kronos.layerLines", fib: "kronos.layerFib",
    adr: "kronos.layerADR", half: "kronos.layerHalf", ha: "kronos.layerHA" };
  const C = {
    buy: "#00E676", sell: "#FF1744", poc: "#FFB300", va: "rgba(0,229,255,",
    lvn: "rgba(179,136,255,", text: "#e6edf7", muted: "#8fa3bf"
  };
  const CSS_TIME = 19800; // same IST shift the chart applies to every timestamp

  function num(v) { return (v === null || v === undefined || Number.isNaN(+v)) ? null : +v; }
  function nf(v, d = 2) { const x = num(v); return x === null ? "—" : x.toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d }); }
  function compact(v) {
    const x = num(v); if (x === null) return "—";
    const a = Math.abs(x);
    if (a >= 1000) return (x < 0 ? "-" : "+") + (a / 1000).toFixed(a >= 10000 ? 0 : 1) + "k";
    return (x < 0 ? "" : "+") + Math.round(x);
  }
  function roundRect(c, x, y, w, h, r) {
    const k = Math.min(r, w / 2, h / 2);
    c.beginPath();
    c.moveTo(x + k, y); c.arcTo(x + w, y, x + w, y + h, k);
    c.arcTo(x + w, y + h, x, y + h, k); c.arcTo(x, y + h, x, y, k);
    c.arcTo(x, y, x + w, y, k); c.closePath();
  }
  function readLayers() {
    Object.keys(OVL.layer).forEach(k => {
      try { const v = localStorage.getItem(LKEYS[k]); if (v !== null) OVL.layer[k] = v === "1"; } catch (e) {}
    });
  }
  function saveLayer(k, on) {
    try { localStorage.setItem(LKEYS[k], on ? "1" : "0"); } catch (e) {}
    OVL.layer[k] = on;
    window.__layerLines = on;
    if (k === "lines" && typeof syncFpLines === "function") { try { syncFpLines(); } catch (e) {} }
    if (k === "fib" && typeof window.__syncFib === "function") { try { window.__syncFib(OVL.intel); } catch (e) {} }
    OVL.sig = ""; draw();
  }

  function ensureCanvas() {
    if (OVL.cv) return true;
    const wrap = document.getElementById("chartWrap");
    if (!wrap) return false;
    let cv = document.getElementById("ovl");
    if (!cv) {
      cv = document.createElement("canvas");
      cv.id = "ovl";
      wrap.appendChild(cv);
    }
    OVL.cv = cv; OVL.ctx = cv.getContext("2d");
    if (!OVL.card) {
      OVL.card = document.createElement("div");
      OVL.card.id = "ovlXray"; OVL.card.className = "ovlcard xray";
      wrap.appendChild(OVL.card);
    }
    if (!OVL.fc) {
      OVL.fc = document.createElement("div");
      OVL.fc.id = "ovlFc"; OVL.fc.className = "ovlcard fc";
      wrap.appendChild(OVL.fc);
    }
    if (typeof ResizeObserver !== "undefined") {
      new ResizeObserver(() => { OVL.w = 0; OVL.sig = ""; }).observe(wrap);
    }
    return true;
  }

  function size() {
    const wrap = document.getElementById("chartWrap");
    if (!wrap || !OVL.cv) return false;
    const w = wrap.clientWidth, h = wrap.clientHeight;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    if (w <= 0 || h <= 0) return false;
    if (OVL.cv.width !== Math.round(w * dpr) || OVL.cv.height !== Math.round(h * dpr) || OVL.dpr !== dpr) {
      OVL.cv.width = Math.round(w * dpr); OVL.cv.height = Math.round(h * dpr);
      OVL.cv.style.width = w + "px"; OVL.cv.style.height = h + "px";
      OVL.dpr = dpr;
    }
    OVL.w = w; OVL.h = h;
    OVL.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return true;
  }

  function fetchIntel(force) {
    if (!OVL.intelSymbol || OVL.intelSymbol !== symbol) {
      OVL.intelSymbol = symbol; OVL.intel = null; OVL.lastFetch = 0;
    }
    if (OVL.loading) return;
    if (!force && Date.now() - OVL.lastFetch < 1000) return;
    OVL.loading = true; OVL.lastFetch = Date.now();
    const want = symbol;
    fetch(`/api/chart-intelligence?symbol=${encodeURIComponent(want)}`, { cache: "no-store" })
      .then(r => r.json())
      .then(j => {
        if (want !== symbol) return;
        OVL.intel = (j && j.symbol === want) ? j : (j && j.symbols ? j.symbols[want] : null);
        OVL.intelAt = Date.now();
        window.__kronosIntel = OVL.intel;
        OVL.sig = "";
        if (typeof window.__syncFib === "function") {
          try { window.__syncFib(OVL.intel); } catch (e) {}
        }
        draw();
      })
      .catch(() => {})
      .finally(() => { OVL.loading = false; });
  }

  function chartTime(sec, tfSec) { return Math.floor(sec / tfSec) * tfSec + CSS_TIME; }

  function aggregateRows(rows, tfSec) {
    const by = new Map();
    (rows || []).forEach(r => {
      const key = Math.floor(r.time / tfSec) * tfSec;
      let row = by.get(key);
      if (!row) {
        row = { time: key, open: r.open, high: r.high, low: r.low, close: r.close,
                buy_vol: 0, sell_vol: 0, delta: 0, bins: new Map(),
                absorption: "", delta_flip: "", trapped: "", stacked: "",
                auction_low: false, auction_high: false, source: r.source };
        by.set(key, row);
      }
      row.high = Math.max(row.high, r.high); row.low = Math.min(row.low, r.low);
      row.close = r.close; row.buy_vol += r.buy_vol || 0; row.sell_vol += r.sell_vol || 0;
      if (!row.absorption && r.absorption) row.absorption = r.absorption;
      if (!row.stacked && r.stacked) row.stacked = r.stacked;
      row.auction_low = row.auction_low || !!r.auction_low;
      row.auction_high = row.auction_high || !!r.auction_high;
      (r.bins || []).forEach(b => {
        const k = Math.round(b.price * 100) / 100;
        const t = row.bins.get(k) || { price: k, bid_vol: 0, ask_vol: 0 };
        t.bid_vol += b.bid_vol || 0; t.ask_vol += b.ask_vol || 0;
        row.bins.set(k, t);
      });
    });
    return Array.from(by.values()).map(row => {
      row.delta = row.buy_vol - row.sell_vol;
      const total = row.buy_vol + row.sell_vol || 1;
      row.buy_pct = row.buy_vol / total * 100;
      row.sell_pct = 100 - row.buy_pct;
      row.bins = Array.from(row.bins.values()).sort((a, b) => a.price - b.price).map(b => {
        const t = b.bid_vol + b.ask_vol || 1;
        return { ...b, total_vol: b.bid_vol + b.ask_vol, buy_imb: b.ask_vol >= 3 * (b.bid_vol || 1) && b.ask_vol > 0 };
      });
      return row;
    }).sort((a, b) => a.time - b.time);
  }

  function fpRows(tfSec) {
    const intel = OVL.intel; if (!intel) return [];
    if (tfSec === 60) return intel.bars_1m || [];
    if (tfSec === 300) return intel.bars_5m || [];
    if (tfSec < 300) return aggregateRows(intel.bars_1m, tfSec);
    return aggregateRows(intel.bars_5m, tfSec);
  }

  function plotW() {
    if (!chart) return OVL.w;
    try {
      const width = chart.priceScale("right").width ? chart.priceScale("right").width() : 92;
      return Math.max(120, OVL.w - (width || 92));
    } catch (e) { return OVL.w - 92; }
  }

  function basis() {
    const d = (typeof data !== "undefined" && data) || {};
    const spot = num((d.spot || {}).ltp);
    const fut = num((((d.futures || {})[symbol]) || {}).ltp) || num((OVL.intel || {}).spot);
    return (spot !== null && fut !== null) ? spot - fut : 0;
  }

  function draw() {
    OVL.raf = 0;
    if (!ensureCanvas() || !size()) return;
    const c = OVL.ctx, W = OVL.w, H = OVL.h;
    c.clearRect(0, 0, W, H);
    if (!chart || !candleSeries || !lastBars.length) { hideCards(); return; }
    const intel = OVL.intel;
    if (!intel || intel.symbol !== symbol) { fetchIntel(); hideCards(); return; }
    const tfSec = tfSeconds(view.tf);
    const pw = plotW();
    OVL.basis = basis();
    const dark = document.documentElement.dataset.theme !== "light";
    C.text = dark ? "#e6edf7" : "#0f172a";
    C.muted = dark ? "#8fa3bf" : "#475569";
    if (OVL.layer.vp) drawProfile(c, intel, pw, H);
    if (OVL.layer.vp) drawFlowZones(c, intel, pw, H);
    if (OVL.layer.fp) drawFootprint(c, intel, tfSec, pw, H);
    if (OVL.layer.f102) drawFan(c, intel, tfSec, pw, H);
    if (OVL.layer.f102) drawForecastCandles(c, intel, tfSec, pw, H);
    if (OVL.layer.adr || OVL.layer.half || OVL.layer.ha) {
      // Pro pack lives beside smart_fibonacci in /api/chart-intelligence; it
      // is the exact causal pack the entry gate reads.
      const pro = intel.pro_indicators || {};
      if (pro.ok) drawProPack(c, intel, pro, pw, H);
    }
    updateXray(intel, tfSec);
    updateCallout(intel);
    OVL.sig = signature(tfSec);
  }

  function signature(tfSec) {
    const r = chart ? chart.timeScale().getVisibleLogicalRange() : null;
    return [symbol, view.tf, OVL.w, OVL.h, OVL.intelAt, OVL.layer.vp, OVL.layer.fp,
      OVL.layer.f102, OVL.layer.adr, OVL.layer.half, OVL.layer.ha,
      r ? Math.round(r.from * 10) : 0, r ? Math.round(r.to * 10) : 0,
      lastBars.length, lastBars.length ? lastBars[lastBars.length - 1].c : 0,
      document.documentElement.dataset.theme].join("|");
  }

  /* ---- Pro indicator pack (causal, published by the engine) -------------- */
  function drawProPack(c, intel, pro, pw, H) {
    const basis = OVL.basis;
    const yOf = p => {
      const v = num(p);
      if (v === null) return null;
      const y = candleSeries.priceToCoordinate(v + basis);
      return (y === null || y < -60 || y > H + 60) ? null : y;
    };
    const hline = (price, color, label, dash, width) => {
      const y = yOf(price);
      if (y === null) return;
      c.save();
      c.strokeStyle = color; c.lineWidth = width || 1;
      c.setLineDash(dash || []);
      c.beginPath(); c.moveTo(0, y); c.lineTo(pw, y); c.stroke();
      c.restore();
      if (label) {
        c.fillStyle = color; c.font = "700 9px ui-monospace,Menlo,monospace";
        c.textAlign = "right"; c.fillText(label, pw - 4, y - 3);
      }
    };
    const polyline = (values, color, width) => {
      if (!Array.isArray(values) || values.length < 2) return;
      const tail = lastBars.slice(-values.length);
      if (tail.length !== values.length) return;
      c.save();
      c.strokeStyle = color; c.lineWidth = width || 1.6;
      c.beginPath();
      let started = false;
      values.forEach((value, i) => {
        const price = num(value); if (price === null) return;
        const x = chart.timeScale().timeToCoordinate(tail[i].t);
        const y = candleSeries.priceToCoordinate(price + basis);
        if (x === null || y === null) return;
        if (!started) { c.moveTo(x, y); started = true; } else { c.lineTo(x, y); }
      });
      c.stroke();
      c.restore();
    };

    if (OVL.layer.adr) {
      hline(pro.trend_decider, "rgba(56,189,248,.95)", "TD " + nf(pro.trend_decider), [7, 4], 1.6);
      hline(pro.rev_h1, "rgba(0,230,118,.55)", "H1 " + nf(pro.rev_h1), [3, 4]);
      hline(pro.rev_h2, "rgba(0,230,118,.35)", "H2 " + nf(pro.rev_h2), [3, 4]);
      hline(pro.rev_l1, "rgba(255,23,68,.55)", "L1 " + nf(pro.rev_l1), [3, 4]);
      hline(pro.rev_l2, "rgba(255,23,68,.35)", "L2 " + nf(pro.rev_l2), [3, 4]);
      [["bull_50", .55], ["bull_75", .42], ["bull_100", .3], ["bull_125", .2]]
        .forEach(([k, a]) => hline(pro[k], `rgba(251,191,36,${a})`, k.replace("bull_", "ADR↑") + "%", [2, 5]));
      [["bear_50", .55], ["bear_75", .42], ["bear_100", .3], ["bear_125", .2]]
        .forEach(([k, a]) => hline(pro[k], `rgba(251,146,60,${a})`, k.replace("bear_", "ADR↓") + "%", [2, 5]));
      if (pro.or_tgt_high) hline(pro.or_tgt_high, "rgba(148,163,184,.7)", "OR↑", [1, 3]);
      if (pro.or_tgt_low) hline(pro.or_tgt_low, "rgba(148,163,184,.7)", "OR↓", [1, 3]);
      c.fillStyle = "rgba(148,163,184,.85)";
      c.font = "700 8px ui-monospace,Menlo,monospace"; c.textAlign = "left";
      c.fillText(`ADR ${nf(pro.adr_10, 0)} · consumed ${nf(pro.adr_consumed_pct, 0)}%`
        + (pro.adr_exhausted ? " · EXHAUSTED" : ""), 2, H - 22);
    }
    if (OVL.layer.half) {
      const htColor = pro.ht_trend === "BULL" ? "#00E676" : pro.ht_trend === "BEAR" ? "#FF1744" : "#8fa3bf";
      polyline(pro.ht_line, htColor, 2);
      if (pro.ht_last) hline(pro.ht_last, htColor, "HT " + pro.ht_trend, [], 1.2);
      if (pro.base_line) hline(pro.base_line, "rgba(179,136,255,.85)", "KIJUN " + nf(pro.base_line), [4, 3]);
      if (pro.ut_stop_10) hline(pro.ut_stop_10, "rgba(255,214,0,.85)", "UT1.0 " + nf(pro.ut_stop_10), [5, 3]);
      if (pro.ut_stop_15) hline(pro.ut_stop_15, "rgba(255,214,0,.55)", "UT1.5 " + nf(pro.ut_stop_15), [5, 3]);
    }
    if (OVL.layer.ha) {
      const color = pro.ha_color === "GREEN" ? "#22c55e" : "#ef4444";
      polyline(pro.t3_line, color, 2.2);
      c.fillStyle = color; c.font = "700 8px ui-monospace,Menlo,monospace";
      c.textAlign = "left";
      c.fillText(`HA T3 ${pro.ha_color || "—"}${pro.ha_flip ? " · FLIP" : ""}`, 2, H - 34);
    }
  }

  function drawProfile(c, intel, pw, H) {
    const bins = intel.profile_bins || [];
    if (!bins.length) return;
    const band = Math.max(46, Math.min(pw * 0.18, 210));
    const basis = OVL.basis;
    const yOf = p => candleSeries.priceToCoordinate(p + basis);
    const poc = num(intel.poc), vah = num(intel.vah), val = num(intel.val);
    const maxTotal = bins.reduce((m, b) => Math.max(m, +b.total_vol || 0), 0) || 1;
    // 70% value-area band behind the histogram and across the pane
    if (vah !== null && val !== null) {
      const y1 = yOf(vah), y2 = yOf(val);
      if (y1 !== null && y2 !== null && y2 > y1) {
        c.fillStyle = C.va + "0.055)";
        c.fillRect(0, y1, pw, y2 - y1);
        c.strokeStyle = C.va + "0.32)"; c.lineWidth = 1;
        [["VAH", y1], ["VAL", y2]].forEach(([label, y]) => {
          c.setLineDash([3, 3]); c.beginPath(); c.moveTo(0, y); c.lineTo(band, y); c.stroke(); c.setLineDash([]);
          c.fillStyle = C.va + "0.95)"; c.font = "700 9px ui-monospace,Menlo,monospace";
          c.textAlign = "right"; c.fillText(label + " " + nf(label === "VAH" ? vah : val, 2), band - 3, y - 3);
        });
      }
    }
    // low-volume vacuum strips: bounce / acceleration zones
    (intel.lvn_zones || []).slice(0, 4).forEach(z => {
      const price = num(z.price ?? z); if (price === null) return;
      const y = yOf(price); if (y === null || y < 0 || y > H) return;
      const h = 5;
      c.fillStyle = C.lvn + "0.14)";
      c.fillRect(0, y - h / 2, band, h);
      c.fillStyle = C.lvn + "0.9)"; c.font = "700 8px ui-monospace,Menlo,monospace";
      c.textAlign = "left"; c.fillText("⚡LVN", 2, y - 4);
    });
    // stacked bid/ask histogram
    bins.forEach(b => {
      const y = yOf(b.price); if (y === null || y < -6 || y > H + 6) return;
      const total = +b.total_vol || 0; if (total <= 0) return;
      const w = Math.max(1.5, total / maxTotal * band);
      const buyW = w * ((+b.buy_vol || 0) / total);
      const sellW = w - buyW;
      const bh = Math.max(2, Math.min(10, H / Math.max(40, bins.length) * 0.92));
      const top = y - bh / 2;
      c.fillStyle = "rgba(0,230,118,0.42)";
      c.fillRect(0, top, buyW, bh);
      c.fillStyle = "rgba(255,23,68,0.42)";
      c.fillRect(buyW, top, sellW, bh);
      if (b.is_poc) {
        c.save();
        c.shadowColor = "rgba(255,179,0,.9)"; c.shadowBlur = 9;
        c.fillStyle = "rgba(255,179,0,.88)";
        c.fillRect(0, top - 0.5, Math.max(w, 3), bh + 1);
        c.restore();
      }
    });
    // POC guide across the full pane
    if (poc !== null) {
      const y = yOf(poc);
      if (y !== null) {
        c.save();
        c.strokeStyle = "rgba(255,179,0,.8)"; c.lineWidth = 1; c.setLineDash([2, 4]);
        c.beginPath(); c.moveTo(0, y); c.lineTo(pw, y); c.stroke();
        c.restore();
        c.fillStyle = "#FFB300"; c.font = "800 9px ui-monospace,Menlo,monospace";
        c.textAlign = "left";
        c.fillText("POC " + nf(poc, 2), band + 4, y - 3);
      }
    }
    c.fillStyle = dark() ? "rgba(148,163,184,.75)" : "rgba(71,85,105,.8)";
    c.font = "700 8px ui-monospace,Menlo,monospace"; c.textAlign = "left";
    c.fillText("VOLUME PROFILE · " + (intel.footprint_source || "BAR_PROXY"), 2, H - 8);
  }

  /* Demand / supply from the session profile itself: a run of contiguous
     high-volume nodes (is_hvn) is acceptance, i.e. a zone where the auction
     found business.  Below the live print it is demand, above it supply. */
  function hvnZones(intel) {
    const bins = intel.profile_bins || [];
    const spot = num(intel.spot);
    if (!bins.length || spot === null) return [];
    const size = num(intel.bin_size) || Math.max(1, Math.abs(+bins[0].price || 1) * 0.002);
    const zones = [];
    let run = null;
    let volSum = 0;
    bins.forEach(b => {
      volSum += +b.total_vol || 0;
      const price = num(b.price);
      if (price === null || !b.is_hvn) { run = null; return; }
      // 3.2 bins tolerates the one normal bin that separates two HVN shelves
      // (a 5-pt ladder puts nodes 15 pts apart, never adjacent).
      if (run && Math.abs(price - run.high) <= size * 3.2) {
        run.high = price; run.vol += +b.total_vol || 0; run.n += 1;
      } else {
        run = { low: price, high: price, vol: +b.total_vol || 0, n: 1 };
        zones.push(run);
      }
    });
    const mean = volSum / Math.max(1, bins.length);
    const out = zones
      .filter(z => z.n >= 2 || z.vol >= mean * 1.6)
      .sort((a, b) => b.vol - a.vol)
      .slice(0, 4)
      .map(z => ({
        low: z.low - size / 2, high: z.high + size / 2,
        side: (z.low + z.high) / 2 < spot ? "demand" : "supply",
      }));
    // Prior-day value area: the classic overnight supply/demand reference.
    const pdv = num(intel.pd_vah), pdl = num(intel.pd_val);
    if (pdv !== null && pdv > spot) out.push({ low: pdv - size / 2, high: pdv + size / 2, side: "supply", pd: true });
    if (pdl !== null && pdl > 0 && pdl < spot) out.push({ low: pdl - size / 2, high: pdl + size / 2, side: "demand", pd: true });
    return out;
  }

  function drawFlowZones(c, intel, pw, H) {
    const zones = hvnZones(intel);
    if (!zones.length) return;
    const basis = OVL.basis;
    const yOf = p => candleSeries.priceToCoordinate(p + basis);
    zones.forEach(z => {
      const y1 = yOf(z.low), y2 = yOf(z.high);
      if (y1 === null || y2 === null) return;
      const top = Math.min(y1, y2), bh = Math.max(3, Math.abs(y2 - y1));
      if (top > H || top + bh < 0) return;
      const demand = z.side === "demand";
      c.fillStyle = demand ? "rgba(0,230,118,0.075)" : "rgba(255,23,68,0.075)";
      c.fillRect(0, top, pw, bh);
      c.save();
      c.setLineDash([3, 3]);
      c.strokeStyle = demand ? "rgba(0,230,118,0.45)" : "rgba(255,23,68,0.45)";
      c.lineWidth = 1;
      c.strokeRect(0.5, top + 0.5, pw - 1, bh - 1);
      c.restore();
      const label = (demand ? "DEMAND " : "SUPPLY ") + nf(z.low, 1) + "–" + nf(z.high, 1) + (z.pd ? " · PD" : "");
      c.font = "800 8px ui-monospace,Menlo,monospace";
      c.textAlign = "right";
      const w = c.measureText(label).width + 8;
      const ty = Math.max(2, Math.min(H - 14, top - 11));
      c.fillStyle = dark() ? "rgba(8,11,17,.86)" : "rgba(255,255,255,.92)";
      roundRect(c, pw - w - 3, ty, w, 12, 3); c.fill();
      c.fillStyle = demand ? "#00E676" : "#FF1744";
      c.fillText(label, pw - 7, ty + 9);
      c.textAlign = "left";
    });
  }

  /* The 12 projected candles.  Each step is 5 minutes of the model horizon:
     open = the previous step's median (the live close at step 0), and the
     wicks are the model's own p90/p10 at that step — no invented geometry.
     The path is re-anchored to the live close exactly like the fan. */
  function drawForecastCandles(c, intel, tfSec, pw, H) {
    const f = intel.forecast || {};
    const p50 = f.p50_curve || [], p90 = f.p90_curve || [], p10 = f.p10_curve || [];
    if (!f.available || p50.length !== 12 || p90.length !== 12 || p10.length !== 12) return;
    const lastBar = lastBars[lastBars.length - 1];
    if (!lastBar) return;
    const x0 = xOfAnchor(tfSec);
    if (x0 === null) return;
    const pubAnchor = num(f.anchor_price);
    const shift = pubAnchor === null ? OVL.basis : lastBar.c - pubAnchor;
    const spacing = barSpacing();
    const stepPx = Math.max(2.4, spacing * (300 / tfSec));
    const bodyW = Math.max(2.5, Math.min(12, stepPx * 0.62));
    const right = Math.min(pw - 2, x0 + stepPx * 12 + stepPx * 0.4);
    const y0 = candleSeries.priceToCoordinate(lastBar.c);
    if (y0 === null) return;
    c.save();
    c.beginPath(); c.rect(0, 0, right, H); c.clip();
    // future bay backdrop + NOW divider
    c.fillStyle = dark() ? "rgba(99,102,241,.055)" : "rgba(79,70,229,.045)";
    c.fillRect(x0 + stepPx * 0.25, 0, Math.max(0, right - x0), H);
    c.setLineDash([3, 4]);
    c.strokeStyle = dark() ? "rgba(226,232,240,.45)" : "rgba(15,23,42,.35)";
    c.lineWidth = 1;
    c.beginPath(); c.moveTo(x0, 18); c.lineTo(x0, H - 6); c.stroke();
    c.setLineDash([]);
    c.fillStyle = C.text; c.font = "800 8px ui-monospace,Menlo,monospace"; c.textAlign = "left";
    c.fillText("NOW", x0 + 3, 24);
    let open = lastBar.c;
    let lastCloseY = null;
    for (let i = 0; i < 12; i++) {
      const close = p50[i] + shift;
      const hi = Math.max(p90[i] + shift, open, close);
      const lo = Math.min(p10[i] + shift, open, close);
      const x = x0 + stepPx * (i + 0.8);
      const yH = candleSeries.priceToCoordinate(hi);
      const yL = candleSeries.priceToCoordinate(lo);
      const yO = candleSeries.priceToCoordinate(open);
      const yC = candleSeries.priceToCoordinate(close);
      if ([yH, yL, yO, yC].some(v => v === null)) { open = close; continue; }
      const bull = close >= open;
      const edge = bull ? C.buy : C.sell;
      c.strokeStyle = edge; c.lineWidth = 1.1;
      c.beginPath(); c.moveTo(x, yH); c.lineTo(x, yL); c.stroke();
      const top = Math.min(yO, yC), bh = Math.max(1.6, Math.abs(yC - yO));
      c.globalAlpha = 0.72;
      c.fillStyle = edge;
      c.fillRect(x - bodyW / 2, top, bodyW, bh);
      c.globalAlpha = 1;
      c.strokeRect(x - bodyW / 2, top, bodyW, bh);
      lastCloseY = yC;
      open = close;
    }
    if (lastCloseY !== null) {
      c.save();
      c.setLineDash([2, 3]);
      c.strokeStyle = "rgba(129,140,248,.75)";
      c.beginPath(); c.moveTo(x0 + stepPx, lastCloseY); c.lineTo(right, lastCloseY); c.stroke();
      c.restore();
      const tag = "t+12 " + nf(p50[11] + shift, 2);
      c.font = "800 8px ui-monospace,Menlo,monospace";
      const tw = c.measureText(tag).width + 8;
      c.fillStyle = dark() ? "rgba(8,11,17,.9)" : "rgba(255,255,255,.94)";
      roundRect(c, right - tw, lastCloseY - 7, tw, 13, 3); c.fill();
      c.strokeStyle = "#818CF8"; c.lineWidth = 1;
      roundRect(c, right - tw, lastCloseY - 7, tw, 13, 3); c.stroke();
      c.fillStyle = "#818CF8"; c.textAlign = "right";
      c.fillText(tag, right - 4, lastCloseY + 3);
      c.textAlign = "left";
    }
    const pct = num(f.bullish_pct);
    c.fillStyle = "rgba(129,140,248,.95)";
    c.font = "800 8px ui-monospace,Menlo,monospace";
    c.fillText("🔮 KRONOS 12 CANDLES · PROJECTED" + (pct === null ? "" : " · " + Math.round(pct) + "% ↑"),
      x0 + stepPx * 0.8, H - 8);
    c.restore();
  }

  function visibleBars() {
    const r = chart.timeScale().getVisibleLogicalRange();
    const out = [];
    const rows = fpRows(tfSeconds(view.tf));
    const tfSec = tfSeconds(view.tf);
    rows.forEach(row => {
      const x = chart.timeScale().timeToCoordinate(chartTime(row.time, tfSec));
      if (x === null || x === undefined) return;
      if (x < -10 || x > plotW() + 10) return;
      out.push({ row, x });
    });
    return { rows: out, spacing: barSpacing(), range: r };
  }

  function barSpacing() {
    const ts = chart.timeScale();
    if (lastBars.length >= 2) {
      const tfSec = tfSeconds(view.tf);
      const a = ts.timeToCoordinate(chartTime(lastBars[lastBars.length - 2].t, tfSec));
      const b = ts.timeToCoordinate(chartTime(lastBars[lastBars.length - 1].t, tfSec));
      if (a !== null && b !== null && Math.abs(b - a) > 0.4) return Math.abs(b - a);
    }
    try { const o = ts.options ? ts.options() : null; if (o && o.barSpacing) return o.barSpacing; } catch (e) {}
    return 8;
  }

  function drawFootprint(c, intel, tfSec, pw, H) {
    const viewport = visibleBars();
    const rows = viewport.rows;
    if (!rows.length) return;
    const spacing = viewport.spacing;
    const tickRows = rows.filter(r => String(r.row.data_mode || "") === "LIVE_TICK").length;
    // Provenance badge: the layer states whether these ladders are real prints
    // or an OHLC estimate, so a trader is never misled about data quality.
    c.save();
    c.font = "800 8px ui-monospace,Menlo,monospace";
    c.textAlign = "right";
    c.fillStyle = tickRows > 0 ? "rgba(0,230,118,.95)" : "rgba(148,163,184,.95)";
    c.fillText(tickRows > 0 ? `🟢 LIVE TICK FLOW · ${tickRows}/${rows.length}`
                            : "⚪ OHLC EST · no tick ladder", pw - 4, H - 20);
    c.textAlign = "left";
    c.restore();
    const zoomed = spacing >= 42; // barSpacing >= 42 px -> full BID x ASK numbers
    const basis = OVL.basis;
    const yOf = p => candleSeries.priceToCoordinate(p + basis);
    const maxAbs = rows.reduce((m, r) => Math.max(m, Math.abs(+r.row.delta || 0)), 1);
    const darkMode = dark();

    rows.forEach(({ row, x }, idx) => {
      const highY = yOf(row.high), lowY = yOf(row.low);
      const bins = (row.bins || []).slice();
      const isTickRow = String(row.data_mode || "") === "LIVE_TICK" && bins.length > 0;
      if (zoomed && idx >= rows.length - 26 && isTickRow) {
        const show = bins
          .filter(b => b.total_vol > 0)
          .sort((a, b) => b.total_vol - a.total_vol)
          .slice(0, 6)
          .sort((a, b) => a.price - b.price);
        const yTop = Math.min(highY ?? H, lowY ?? 0), yBot = Math.max(highY ?? 0, lowY ?? H);
        show.forEach(b => {
          const y = yOf(b.price); if (y === null) return;
          if (y < yTop - 8 || y > yBot + 8) return;
          const buy = Math.round(b.ask_vol || 0), sell = Math.round(b.bid_vol || 0);
          const imb = (buy >= 3 * Math.max(1, sell)) ? "b" : (sell >= 3 * Math.max(1, buy)) ? "s" : "";
          if (imb) {
            c.fillStyle = imb === "b" ? "rgba(0,230,118,.20)" : "rgba(255,23,68,.20)";
            c.save(); c.shadowColor = imb === "b" ? "rgba(0,230,118,.8)" : "rgba(255,23,68,.8)";
            c.shadowBlur = 6; roundRect(c, x - 22, y - 5.5, 44, 11, 3); c.fill(); c.restore();
          }
          c.font = "700 9px ui-monospace,Menlo,monospace";
          c.textAlign = "right"; c.fillStyle = "rgba(255,90,110,.95)";
          c.fillText(String(sell), x - 2.5, y + 3);
          c.textAlign = "left"; c.fillStyle = "#00E676";
          c.fillText(String(buy), x + 2.5, y + 3);
        });
        if (row.stacked) {
          const ys = show.map(b => yOf(b.price)).filter(y => y !== null);
          if (ys.length > 1) {
            c.strokeStyle = "rgba(255,214,0,.55)"; c.lineWidth = 1;
            roundRect(c, x - 24, Math.min(...ys) - 7, 48, Math.max(...ys) - Math.min(...ys) + 14, 3);
            c.stroke();
          }
        }
        if (row.auction_high && lowY !== null) {
          c.fillStyle = "rgba(0,229,255,.9)"; c.font = "700 8px ui-monospace"; c.textAlign = "center";
          c.fillText("0", x, (highY ?? 0) - 4);
        }
        if (row.auction_low && highY !== null) {
          c.fillStyle = "rgba(0,229,255,.9)"; c.font = "700 8px ui-monospace"; c.textAlign = "center";
          c.fillText("0", x, (lowY ?? 0) + 10);
        }
      } else {
        // clean mode: one delta tag, absorption ring, flip / trap micro badges
        const delta = +row.delta || 0;
        const key = Math.abs(delta) >= maxAbs * 0.16;
        if (key && lowY !== null && highY !== null) {
          const below = delta < 0;
          const y = below ? Math.min(H - 4, lowY + 11) : Math.max(9, highY - 8);
          c.font = "800 9px ui-monospace,Menlo,monospace";
          c.textAlign = "center";
          c.fillStyle = delta >= 0 ? "rgba(0,230,118,.96)" : "rgba(255,80,105,.96)";
          c.fillText(compact(delta), x, y);
        }
        // Signal glyphs are tick-derived; an OHLC-estimated bar cannot fire
        // them, so they are simply not drawn.
        if (isTickRow && row.absorption) {
          c.fillStyle = "rgba(255,179,0,.95)";
          c.beginPath(); c.arc(x, (lowY ?? H) + 3, 2.4, 0, Math.PI * 2); c.fill();
        }
        if (isTickRow && row.delta_flip) {
          c.fillStyle = "rgba(255,214,0,.95)"; c.font = "700 8px ui-monospace"; c.textAlign = "center";
          c.fillText("⚡", x, (lowY ?? H) + 15);
        }
        if (isTickRow && row.trapped) {
          c.fillStyle = "rgba(255,140,0,.95)"; c.font = "700 8px ui-monospace"; c.textAlign = "center";
          c.fillText("🪤", x, (highY ?? 0) - 12);
        }
        if (isTickRow && row.stacked) {
          c.strokeStyle = "rgba(255,214,0,.4)"; c.lineWidth = 1;
          c.beginPath(); c.moveTo(x - 4, (lowY ?? H) + 4); c.lineTo(x + 4, (lowY ?? H) + 4); c.stroke();
        }
      }
    });
    if (!darkMode) { /* palette already dark text */ }
  }

  function updateXray(intel, tfSec) {
    const el = OVL.card;
    if (!el) return;
    if (!OVL.layer.fp) { el.style.display = "none"; return; }
    const live = intel.live_footprint || (fpRows(tfSec).slice(-1)[0]);
    if (!live) { el.style.display = "none"; return; }
    // Honesty gate: a Bid x Ask ladder may only be shown when aggressors were
    // actually observed.  An OHLC-only bar has no exchange tick ladder, so the
    // card says so instead of drawing an estimated one.
    const liveMode = String(live.data_mode || (live.source === "TICK" ? "LIVE_TICK" : "OHLC_EST"));
    if (liveMode !== "LIVE_TICK") {
      el.innerHTML = `<div class="xh"><span>⚪ OHLC ESTIMATE · FUT</span><b class="">NO TICKS</b></div>`
        + `<div class="src" style="padding:6px 8px;line-height:1.5">No exchange tick ladder for this bar.<br>`
        + `Volume split is a CLV bar estimate, not Bid x Ask prints.</div>`;
      el.style.display = "block";
      el.style.left = "8px";
      el.style.top = "64px";
      return;
    }
    const buy = num(live.buy_pct) ?? 50, sell = 100 - buy;
    const bins = (live.bins || []).slice().sort((a, b) => b.total_vol - a.total_vol).slice(0, 5);
    const rows = bins.map(b => `<div class="xr"><span class="bid">${Math.round(b.bid_vol || 0)}</span>`
      + `<span class="px">${nf(b.price)}</span><span class="ask">${Math.round(b.ask_vol || 0)}</span></div>`).join("");
    el.innerHTML = `<div class="xh"><span>LIVE X-RAY · FUT</span><b class="${live.delta >= 0 ? "b" : "r"}">Δ ${compact(live.delta)}</b></div>`
      + `<div class="xr head"><span>BID</span><span>PRICE</span><span>ASK</span></div>${rows}`
      + `<div class="xm"><span class="b">BUYERS ${Math.round(buy)}%</span><span class="bar"><i style="width:${buy}%"></i></span><span class="r">${Math.round(sell)}% SELLERS</span></div>`;
    el.style.display = "block";
    // A fixed, always-visible HUD in the top-left gutter; the right side of the
    // pane belongs to the future fan and its callout, so nothing can collide.
    el.style.left = "8px";
    el.style.top = "64px";
  }

  function xOfAnchor(tfSec) {
    if (!lastBars.length) return null;
    const last = lastBars[lastBars.length - 1];
    return chart.timeScale().timeToCoordinate(chartTime(last.t, tfSec));
  }

  function updateCallout(intel) {
    const el = OVL.fc;
    if (!el) return;
    const f = intel.forecast || {};
    if (!OVL.layer.f102 || !f.available || !(f.paths_100 || []).length) { el.style.display = "none"; return; }
    const bull = num(f.bullish_pct) ?? 50;
    const up = bull >= 50;
    const liveClose = lastBars.length ? lastBars[lastBars.length - 1].c : null;
    const pubAnchor = num(f.anchor_price);
    const fanShift = (liveClose !== null && pubAnchor !== null) ? liveClose - pubAnchor : OVL.basis;
    const badge = f.badge === "NEURAL" ? "NEURAL" : "PROJECTED";
    const badgeCls = f.badge === "NEURAL" ? "neural" : "proj";
    el.innerHTML = `<div class="xh"><span>🧠 102M · 60m FORECAST</span><b class="bd ${badgeCls}">${badge}</b></div>`
      + `<div class="dir ${up ? "b" : "r"}">${up ? "▲" : "▼"} ${nf(bull, 0)}% ${up ? "BULLISH" : "BEARISH"} (${f.paths_bullish ?? 0}/100 paths)</div>`
      + `<div class="lvls">p90 <b>${nf(f.p90_curve ? f.p90_curve[11] + fanShift : null)}</b> · p50 <b>${nf(f.p50_curve ? f.p50_curve[11] + fanShift : null)}</b> · p10 <b>${nf(f.p10_curve ? f.p10_curve[11] + fanShift : null)}</b></div>`
      + `<div class="src">${f.cone_source || "—"} · ${(f.paths_source || "").replace(/_/g, " ").toLowerCase()} · ${f.decision_eligible ? "ELIGIBLE" : "WATCH ONLY"}</div>`;
    el.style.display = "block";
    const tfSec = tfSeconds(view.tf);
    const x0 = xOfAnchor(tfSec);
    if (x0 === null) return;
    const spacing = barSpacing();
    const steps = 12 * (300 / tfSec);
    const xTip = Math.min(plotW() - 8, x0 + spacing * steps);
    const yTip = candleSeries.priceToCoordinate(f.p50_curve ? f.p50_curve[11] + fanShift : f.anchor_price);
    // Prefer the clean future space to the right of the tip; the fan itself
    // must never be covered by its own callout.
    // At full-session zoom the 12-step tip is only a few dozen pixels wide, so
    // any card pinned to it hides the fan.  Dock the callout in the empty
    // lower-right corner and let the fan breathe above it.
    el.style.left = Math.max(4, Math.min(OVL.w - 192, plotW() - 200)) + "px";
    el.style.top = Math.max(OVL.h * 0.55, OVL.h - 210) + "px";
    avoidXray(el);
    avoidHud(el);
  }

  function avoidHud(el) {
    const hud = document.getElementById("pnlHud");
    if (!hud || hud.style.display === "none") return;
    const er = el.getBoundingClientRect(), hr = hud.getBoundingClientRect();
    const hits = er.left < hr.right + 8 && hr.left < er.right + 8
      && er.top < hr.bottom + 8 && hr.top < er.bottom + 8;
    if (!hits) return;
    const wrap = document.getElementById("chartWrap").getBoundingClientRect();
    const nt = hr.bottom - wrap.top + 8;
    if (nt + er.height < OVL.h - 6) el.style.top = nt + "px";
  }

  // The caller measures CSS boxes only when the data changes, never per frame.
  function avoidXray(el) {
    const x = OVL.card;
    if (!x || x.style.display === "none") return;
    const er = el.getBoundingClientRect();
    const xr = x.getBoundingClientRect();
    const hits = er.left < xr.right + 8 && xr.left < er.right + 8
      && er.top < xr.bottom + 8 && xr.top < er.bottom + 8;
    if (!hits) return;
    const wrap = document.getElementById("chartWrap").getBoundingClientRect();
    let nt = xr.bottom - wrap.top + 8;
    if (nt + er.height > OVL.h - 6) nt = Math.max(6, xr.top - wrap.top - er.height - 8);
    el.style.top = nt + "px";
  }

  function hideCards() {
    if (OVL.card) OVL.card.style.display = "none";
    if (OVL.fc) OVL.fc.style.display = "none";
  }

  function ensureScaleSeries() {
    if (!chart || !chart.addLineSeries || OVL.scaleUp) return;
    const opts = { color: "rgba(0,0,0,0.01)", lineWidth: 1, priceLineVisible: false,
                   lastValueVisible: false, crosshairMarkerVisible: false };
    OVL.scaleUp = chart.addLineSeries(opts);
    OVL.scaleDown = chart.addLineSeries(opts);
  }

  function drawFan(c, intel, tfSec, pw, H) {
    const f = intel.forecast || {};
    if (!f.available || !(f.paths_100 || []).length) return;
    // Keep the p10..p90 envelope inside the auto-fitted price scale: two almost
    // invisible line series grow the scale without painting anything.
    const lastBar = lastBars[lastBars.length - 1];
    if (!lastBar) return;
    const liveAnchor = lastBar.c;
    // The cone is published around the predictor's snapshot price; translate it
    // so every path leaves the LIVE close (this also folds in futures basis).
    const pubAnchor = num(f.anchor_price);
    const fanShift = pubAnchor === null ? OVL.basis : liveAnchor - pubAnchor;
    ensureScaleSeries();
    if (OVL.scaleUp && OVL.scaleDown && f.p90_curve && f.p10_curve) {
      // The scale series must live on the chart's own clock, not the feed's
      // last (possibly hours-old) bar, or it cannot expand the visible range.
      const t0 = chartTime(lastBar.t, tfSec);
      const up = [{ time: t0, value: liveAnchor }];
      const down = [{ time: t0, value: liveAnchor }];
      let prev = t0;
      for (let i = 0; i < 12; i++) {
        // Snap each 5m horizon step onto the selected candle grid; on 15m/30m
        // several steps collapse into one slot, exactly like the fan does.
        const t = t0 + tfSec * Math.round(300 * (i + 1) / tfSec);
        if (t <= prev) continue;
        prev = t;
        up.push({ time: t, value: f.p90_curve[i] + fanShift });
        down.push({ time: t, value: f.p10_curve[i] + fanShift });
      }
      try { OVL.scaleUp.setData(up); OVL.scaleDown.setData(down); } catch (e) {}
    }
    const x0 = xOfAnchor(tfSec);
    if (x0 === null) return;
    const spacing = barSpacing();
    const steps = 12;
    const stepPx = spacing * (300 / tfSec);
    const anchor = lastBar.c; // the fan is pinned to the live chart close
    const yOf = p => candleSeries.priceToCoordinate(p + fanShift);
    const y0 = candleSeries.priceToCoordinate(anchor); if (y0 === null) return;
    const xAt = i => x0 + stepPx * (i + 1);
    const right = Math.min(pw - 2, xAt(steps - 1) + stepPx * 0.7);
    c.save();
    c.beginPath(); c.rect(0, 0, right, H); c.clip();

    // probability envelope
    const p90 = f.p90_curve || [], p10 = f.p10_curve || [];
    if (p90.length === steps && p10.length === steps) {
      c.beginPath(); c.moveTo(x0, y0);
      for (let i = 0; i < steps; i++) {
        const x = xAt(i), y = yOf(p90[i]);
        if (y === null) continue;
        c.lineTo(x, y);
      }
      for (let i = steps - 1; i >= 0; i--) {
        const x = xAt(i), y = yOf(p10[i]);
        if (y === null) continue;
        c.lineTo(x, y);
      }
      c.closePath();
      c.fillStyle = "rgba(0,229,255,0.08)";
      c.fill();
      c.strokeStyle = "rgba(0,229,255,.35)"; c.lineWidth = 1; c.setLineDash([3, 4]);
      [p90, p10].forEach(line => {
        c.beginPath(); c.moveTo(x0, y0);
        line.forEach((v, i) => { const x = xAt(i), y = yOf(v); if (y === null) return; c.lineTo(x, y); });
        c.stroke();
      });
      c.setLineDash([]);
    }

    // 100 sampled futures, one tone (like the model's spread chart), all from
    // the same live close so the fan reads as probability, not a price gap.
    c.lineWidth = 0.8; c.globalAlpha = 0.22; c.strokeStyle = "rgba(150,190,255,0.95)";
    (f.paths_100 || []).forEach(path => {
      if (!path || path.length < steps) return;
      c.beginPath(); c.moveTo(x0, y0);
      for (let i = 0; i < steps; i++) { const y = yOf(path[i]); if (y !== null) c.lineTo(xAt(i), y); }
      c.stroke();
    });
    c.globalAlpha = 1;

    // glowing median = the forecast
    const p50 = f.p50_curve || [];
    if (p50.length === steps) {
      c.save();
      c.strokeStyle = "#FF5252";
      c.lineWidth = 2.4; c.shadowColor = c.strokeStyle; c.shadowBlur = 10;
      c.beginPath(); c.moveTo(x0, y0);
      p50.forEach((v, i) => { const x = xAt(i), y = yOf(v); if (y === null) return; c.lineTo(x, y); });
      c.stroke(); c.restore();
    }
    c.restore();
  }

  function dark() { return document.documentElement.dataset.theme !== "light"; }
  function requestDraw() { if (!OVL.raf) OVL.raf = requestAnimationFrame(draw); }
  window.__ovlSchedule = requestDraw;

  function tick() {
    requestAnimationFrame(tick);
    if (document.hidden) return;
    if (symbol !== OVL.seenSymbol) {
      OVL.seenSymbol = symbol; OVL.intel = null; OVL.sig = ""; OVL.lastFetch = 0;
      hideCards(); fetchIntel(true);
    }
    if (!OVL.intel || Date.now() - OVL.intelAt > 2000) fetchIntel();
    const tfSec = tfSeconds(view.tf);
    if (signature(tfSec) !== OVL.sig) draw();
  }

  function buildPills() {
    const bar = document.getElementById("layerBar");
    if (!bar) return;
    const defs = [["vp", "📊 Volume Profile", "Session profile · buy/sell bins"],
      ["fp", "🔢 Bid×Ask Footprint", "Per-candle footprint ladder"],
      ["f102", "🧠 102M 100-Way 60m", "100 paths · next 60 minutes"],
      ["fib", "📐 Smart Fib", "Confirmed 5m swings · golden pocket + extensions"],
      ["lines", "🎯 Trade & Supply/Demand Lines", "Plan and profile lines"],
      ["adr", "📏 ADR + TD", "Trend decider · OptionMate H1/H2/L1/L2 · TBU OR · causal ADR 50/75/100/125"],
      ["half", "🌊 HalfTrend + UT", "HalfTrend step · Ichimoku Kijun 26 · UT Bot trailing stop"],
      ["ha", "🕯️ HA T3", "T3-smoothed Heikin-Ashi trend ribbon (visual only)"]];
    bar.innerHTML = defs.map(([k, label, title]) =>
      `<button class="pill go lpill${OVL.layer[k] ? " on" : " off"}" data-layer="${k}" title="${title}">${label}</button>`).join("");
    bar.onclick = e => {
      const b = e.target.closest("[data-layer]"); if (!b) return;
      const k = b.dataset.layer;
      saveLayer(k, !OVL.layer[k]);
      b.classList.toggle("on", OVL.layer[k]);
      b.classList.toggle("off", !OVL.layer[k]);
    };
  }

  function boot() {
    readLayers();
    window.__layerLines = OVL.layer.lines;
    if (!ensureCanvas()) { setTimeout(boot, 400); return; }
    buildPills();
    fetchIntel(true);
    requestAnimationFrame(tick);
    // keep the forming bar's card fresh even while the market is quiet
    setInterval(() => { if (!document.hidden && OVL.layer.fp) { const t = tfSeconds(view.tf); if (OVL.intel) updateXray(OVL.intel, t); } }, 1000);
  }

  window.__ovlDebug = () => {
    const tf = tfSeconds(view.tf);
    const x0 = xOfAnchor(tf);
    const sp = barSpacing();
    const f = (OVL.intel || {}).forecast || {};
    return { tf, x0, spacing: sp, plotW: plotW(), canvasW: OVL.w,
             lastBarTime: lastBars.length ? lastBars[lastBars.length - 1].t : null,
             anchorTime: f.anchor_time, stepPx: sp * (300 / tf), paths: (f.paths_100 || []).length,
             firstPath: (f.paths_100 || [])[0], anchorPrice: f.anchor_price,
             yAnchor: candleSeries ? candleSeries.priceToCoordinate(f.anchor_price) : null };
  };
  window.__overlay = () => ({
    intel: !!OVL.intel, symbol: OVL.intel && OVL.intel.symbol, layers: { ...OVL.layer },
    paths: OVL.intel && OVL.intel.forecast ? (OVL.intel.forecast.paths_100 || []).length : 0,
    badge: OVL.intel && OVL.intel.forecast ? OVL.intel.forecast.badge : null,
    bins: OVL.intel ? (OVL.intel.profile_bins || []).length : 0,
    bars: OVL.intel ? (OVL.intel.bars_1m || []).length : 0,
    w: OVL.w, h: OVL.h, dpr: OVL.dpr, spacing: barSpacing(), basis: OVL.basis,
    zoomed: barSpacing() >= 42,
    pixels: (function () {
      if (!OVL.cv) return 0;
      try {
        const c = OVL.cv.getContext("2d");
        const d = c.getImageData(0, 0, OVL.cv.width, OVL.cv.height).data;
        let count = 0;
        for (let i = 3; i < d.length; i += 16) if (d[i] > 0) count++;
        return count;
      } catch (e) { return -1; }
    })()
  });

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
