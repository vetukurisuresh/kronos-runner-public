/* KRONOS PRO V5 — live terminal engine.
   Data path: /api/kronos/live-stream (SSE, ~10 fps, 171 ticks/s upstream)
   + /api/fast-tick fallback, /api/kronos/tape (cached), /api/kronos/tv (cached),
   /api/model-audit, /api/ledger, /api/trade/mode, /api/chart-intelligence. */
(function () {
  "use strict";

  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };

  var S = {
    symbol: "NIFTY", tf: "5m", gen: 0,
    tape: null, tv: null, audit: null, ledger: null, mode: null, intel: null,
    bars: [], overlays: {}, forecast: null, popup: null, state: null, pack: {},
    live: null, liveAt: 0, tickSeq: 0, rateSamples: [], rtt: 0,
    spotView: { count: 140, end: null },
    optView: { count: 80, end: null },
    flags: { vwap: true, ema: true, profile: true, levels: true, forecast: true, plan: true, tbu: true, ht: true, om: true },
    optionTape: null, dte: null,
    hover: null, hoverOpt: null, streamOk: false, errors: 0,
    lastSpot: 0, lastOpt: 0, snap: {},
    desk: null, deskFilter: "AUTO", theme: null, invOpen: null,
    modelPick: {}, modelApplied: false, modelShowDetail: false
  };

  /* ------------------------------------------------------------------ */
  /* formatting                                                          */
  /* ------------------------------------------------------------------ */
  function num(v, d) {
    if (v === null || v === undefined || v === "" || !isFinite(v)) return "\u2014";
    d = d === undefined ? 2 : d;
    return Number(v).toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  function inr(v) {
    if (v === null || v === undefined || !isFinite(v)) return "\u2014";
    return "\u20b9" + Math.round(Number(v)).toLocaleString("en-IN");
  }
  function pct(v, d) {
    if (v === null || v === undefined || !isFinite(v)) return "\u2014";
    return (Number(v) >= 0 ? "+" : "") + Number(v).toFixed(d === undefined ? 1 : d) + "%";
  }
  function istClock() {
    var d = new Date(Date.now() + (330 + new Date().getTimezoneOffset()) * 60000);
    return d.toTimeString().slice(0, 8);
  }
  function istDay(sec) {
    if (!sec) return "";
    var d = new Date(Number(sec) * 1000 + 19800000);
    return d.toISOString().slice(0, 10);
  }
  function esc(v) {
    return String(v === null || v === undefined ? "" : v).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function hhmm(t) {
    if (!t) return "\u2014";
    var d = new Date(t * 1000 + 19800000);
    return d.toISOString().slice(11, 16);
  }
  function dayLabel(t) {
    if (!t) return "";
    var d = new Date(t * 1000 + 19800000);
    var mon = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
    return d.toISOString().slice(8, 10) + " " + mon[d.getUTCMonth()];
  }
  function txt(id, v) { var e = document.getElementById(id); if (e) e.textContent = v; }
  function html(id, v) { var e = document.getElementById(id); if (e) e.innerHTML = v; }
  function cls(id, v) {
    var e = document.getElementById(id);
    if (!e) return;
    e.className = v;
  }
  function safe(fn) { return function () { try { return fn.apply(null, arguments); } catch (e) { S.errors++; console.warn(e); } }; }

  /* ------------------------------------------------------------------ */
  /* transport                                                           */
  /* ------------------------------------------------------------------ */
  function J(url) {
    var t0 = performance.now();
    return fetch(url, { cache: "no-store" }).then(function (r) {
      if (!r.ok) throw new Error(url + " " + r.status);
      return r.json().then(function (j) {
        /* Only the tiny probes measure round trip; a 341 KB tape build is not a ping. */
        if (url.indexOf("ping") >= 0 || url.indexOf("fast-tick") >= 0) {
          S.rtt = performance.now() - t0;
        }
        return j;
      });
    });
  }

  function loop(fn, ms) {
    var stop = false;
    function step() {
      if (stop) return;
      Promise.resolve(safe(fn)()).catch(function (e) {
        S.errors++;
        if (window.console) console.warn("[loop]", e);
      }).then(function () { if (!stop) setTimeout(step, ms); });
    }
    step();
    return function () { stop = true; };
  }

  /* ------------------------------------------------------------------ */
  /* canvas helpers                                                      */
  /* ------------------------------------------------------------------ */
  function fit(cv) {
    var dpr = window.devicePixelRatio || 1;
    var w = cv.clientWidth || 600, h = cv.clientHeight || 300;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
    }
    var ctx = cv.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx: ctx, w: w, h: h };
  }

  var C = {
    up: "#12b981", up2: "#3ce3a4", down: "#f43f5e", down2: "#ff7288",
    grid: "rgba(255,255,255,.065)", axis: "#9fb0c6", text: "#c3d1e2",
    vwap: "#22d3ee", ema21: "#a78bfa", ema89: "#f5b544",
    profile: "rgba(34,211,238,.30)", poc: "#f5b544", last: "#e9eff8",
    fc: "#dbe4f0", fcBand: "rgba(219,228,240,.10)"
  };

  function niceTicks(min, max, n) {
    if (!isFinite(min) || !isFinite(max) || max <= min) return [min];
    var span = max - min;
    var step = Math.pow(10, Math.floor(Math.log(span / n) / Math.LN10));
    var err = (span / n) / step;
    if (err >= 7.5) step *= 10; else if (err >= 3.5) step *= 5; else if (err >= 1.5) step *= 2;
    var out = [], v = Math.ceil(min / step) * step;
    for (; v <= max + 1e-9; v += step) out.push(Math.round(v / step) * step);
    return out;
  }

  function priceDecimals(v) {
    var a = Math.abs(v);
    if (a >= 1000) return 2;
    if (a >= 100) return 2;
    if (a >= 10) return 2;
    return 2;
  }

  /* ------------------------------------------------------------------ */
  /* generic candle plot                                                 */
  /* ------------------------------------------------------------------ */
  function shortVol(v) {
    if (!isFinite(v) || v <= 0) return "";
    if (v >= 1e6) return (v / 1e6).toFixed(2) + "M";
    if (v >= 1e3) return Math.round(v / 1e3) + "K";
    return String(Math.round(v));
  }

  function dayFull(t) {
    if (!t) return "";
    var d = new Date(Number(t) * 1000 + 19800000);
    var wd = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"][d.getUTCDay()];
    var mon = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"][d.getUTCMonth()];
    var iso = d.toISOString();
    return wd + " " + iso.slice(8, 10) + " " + mon + " '" + iso.slice(2, 4);
  }

  /* A TradingView-shaped frame: candles on the left, a bright price ladder on
     the right, a volume pane under the tape, and a two-row time axis that names
     every session and its clock.  The price scale is fitted to the bars that
     are actually on screen - a far-away level can no longer squash the tape. */
  function plot(cv, cfg) {
    var f = fit(cv), ctx = f.ctx, w = f.w, h = f.h;
    ctx.clearRect(0, 0, w, h);
    var bars = cfg.bars || [];
    if (!bars.length) return null;

    var axW = Math.max(100, Math.min(144, Math.round(w * 0.096)));
    var padT = 12;
    var timeB = cfg.padB === undefined ? 46 : Math.max(22, cfg.padB);
    var volH = cfg.volume === false ? 0 : Math.max(18, Math.round(h * 0.15));
    var gapV = volH ? 9 : 0;
    var plotW = Math.max(20, w - axW - 8);
    var plotH = Math.max(20, h - padT - timeB - volH - gapV);
    var total = bars.length;
    var count = Math.max(18, Math.min(cfg.count || 140, total));
    var end = cfg.end === null || cfg.end === undefined ? total - 1 : Math.min(total - 1, Math.max(0, cfg.end));
    var start = Math.max(0, end - count + 1);
    var step = plotW / Math.max(1, count);
    var axisX = 6 + plotW;
    var x = function (i) { return 6 + (i - start + 0.5) * step; };

    /* ---- scale from the visible candles, then the overlays on top ----- */
    var lo = Infinity, hi = -Infinity, i, b;
    for (i = start; i <= end; i++) {
      b = bars[i];
      var bl = Number(b.l), bh = Number(b.h);
      if (isFinite(bl) && bl < lo) lo = bl;
      if (isFinite(bh) && bh > hi) hi = bh;
    }
    if (!isFinite(lo) || !isFinite(hi)) return null;
    var barsLo = lo, barsHi = hi;

    var series = [];
    var addSeries = function (points, color, width, dash) {
      if (!points || !points.length) return;
      var vals = [];
      for (var k = 0; k < points.length; k++) {
        var pt = points[k];
        if (!pt || pt.length < 2) continue;
        var idx = cfg.tIndex ? cfg.tIndex[pt[0]] : k;
        var val = Number(pt[1]);
        if (idx === undefined || idx === null || idx < start || idx > end || !isFinite(val)) continue;
        vals.push([idx, val]);
        if (val < lo) lo = val;
        if (val > hi) hi = val;
      }
      if (vals.length) series.push({ vals: vals, color: color, width: width, dash: dash });
    };
    if (cfg.vwap && S.flags.vwap) addSeries(cfg.vwap, C.vwap, 1.4);
    if (cfg.ema21 && S.flags.ema) addSeries(cfg.ema21, C.ema21, 1.1);
    if (cfg.ema89 && S.flags.ema) addSeries(cfg.ema89, C.ema89, 1.1);
    var steps = cfg.steps || [];
    for (i = 0; i < steps.length; i++) addSeries(steps[i].points, steps[i].color, steps[i].width, steps[i].dash);

    if (hi - lo < 1e-6) { hi += 1; lo -= 1; }

    /* A level that sits far outside the tape gets a tag on the axis instead of
       stretching the y-range into an empty screen. */
    var allLines = cfg.lines || [];
    var band = Math.max((barsHi - barsLo) * 1.35, 1e-6);
    var nearLines = [], farLines = [], L, lv;
    for (i = 0; i < allLines.length; i++) {
      L = allLines[i];
      lv = Number(L.price);
      if (!isFinite(lv)) continue;
      if (lv >= barsLo - band && lv <= barsHi + band) {
        nearLines.push(L);
        if (lv < lo) lo = lv;
        if (lv > hi) hi = lv;
      } else {
        farLines.push(L);
      }
    }

    var padY = (hi - lo) * 0.075;
    lo -= padY; hi += padY;
    var y = function (p) { return padT + plotH - ((p - lo) / (hi - lo)) * plotH; };

    /* ---- grid + bright price ladder ---------------------------------- */
    var ticks = niceTicks(lo, hi, 6), dec = priceDecimals(hi);
    ctx.fillStyle = "rgba(255,255,255,.018)";
    ctx.fillRect(axisX + 1, 0, axW - 4, h);
    ctx.font = "800 13px ui-monospace,Consolas,monospace";
    ctx.textAlign = "left"; ctx.textBaseline = "middle";
    for (i = 0; i < ticks.length; i++) {
      var yy = Math.round(y(ticks[i])) + 0.5;
      if (yy < padT - 1 || yy > padT + plotH + 1) continue;
      ctx.strokeStyle = C.grid;
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(6, yy); ctx.lineTo(axisX, yy); ctx.stroke();
      ctx.fillStyle = "#eef3fa";
      ctx.fillText(num(ticks[i], dec), axisX + 10, yy);
      ctx.fillStyle = "rgba(159,176,198,.6)";
      ctx.fillRect(axisX + 2, yy - 1, 4, 2);
    }
    ctx.strokeStyle = "rgba(160,180,205,.38)";
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(axisX + 0.5, 0); ctx.lineTo(axisX + 0.5, h); ctx.stroke();

    /* ---- volume profile behind the candles --------------------------- */
    var prof = cfg.profile || [];
    if (prof.length) {
      var vmax = 0;
      for (i = 0; i < prof.length; i++) vmax = Math.max(vmax, Number(prof[i].total_vol) || 0);
      var maxW = Math.min(58, plotW * 0.22);
      for (i = 0; i < prof.length; i++) {
        var pb = prof[i], py = y(Number(pb.price));
        if (py < padT || py > padT + plotH) continue;
        var bw = vmax > 0 ? (Number(pb.total_vol) / vmax) * maxW : 0;
        ctx.fillStyle = pb.is_poc ? "rgba(245,181,68,.55)" : (pb.in_value_area ? C.profile : "rgba(132,148,169,.16)");
        var bh2 = Math.max(1, Math.min(plotH / Math.max(prof.length, 1) - 0.6, 8));
        ctx.fillRect(axisX - bw, py - bh2 / 2, bw, bh2);
      }
    }

    /* ---- volume pane (its own scale, TradingView style) -------------- */
    if (volH > 0) {
      var vy0 = padT + plotH + gapV, vh2 = Math.max(6, volH - 4), vmaxAll = 0;
      for (i = start; i <= end; i++) vmaxAll = Math.max(vmaxAll, Number(bars[i].v) || 0);
      ctx.strokeStyle = "rgba(160,180,205,.20)";
      ctx.beginPath(); ctx.moveTo(6, vy0 - 3.5); ctx.lineTo(axisX, vy0 - 3.5); ctx.stroke();
      for (i = start; i <= end; i++) {
        var vb = bars[i], vv = Number(vb.v) || 0;
        var vh3 = vmaxAll > 0 ? (vv / vmaxAll) * vh2 : 0;
        var vup = Number(vb.c) >= Number(vb.o);
        ctx.fillStyle = vup ? "rgba(18,185,129,.42)" : "rgba(244,63,94,.42)";
        var bwid = Math.max(1, Math.min(step * 0.68, 12));
        ctx.fillRect(x(i) - bwid / 2, vy0 + vh2 - vh3, bwid, vh3);
      }
      if (vmaxAll > 0) {
        ctx.font = "700 10px ui-monospace,Consolas,monospace";
        ctx.fillStyle = "rgba(159,176,198,.9)";
        ctx.textAlign = "left"; ctx.textBaseline = "top";
        ctx.fillText(shortVol(vmaxAll), axisX + 10, vy0 + 1);
      }
    }

    /* ---- candles ------------------------------------------------------ */
    var bodyW = Math.max(1.2, Math.min(step * 0.7, 16));
    for (i = start; i <= end; i++) {
      b = bars[i];
      var o = Number(b.o), cq = Number(b.c), hh2 = Number(b.h), ll = Number(b.l);
      var col = cq >= o ? C.up : C.down;
      var cx = x(i);
      ctx.strokeStyle = col; ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(cx) + 0.5, y(hh2));
      ctx.lineTo(Math.round(cx) + 0.5, y(ll));
      ctx.stroke();
      var y1 = y(Math.max(o, cq)), y2 = y(Math.min(o, cq));
      ctx.fillStyle = col;
      ctx.fillRect(cx - bodyW / 2, y1, bodyW, Math.max(1, y2 - y1));
    }

    /* ---- time axis: session separators, clock, full date -------------- */
    var baseY = padT + plotH + (volH ? gapV + volH : 0) + 5;
    var per = Math.max(1, Math.round(plotW / 96));
    var lastKey = null, dayRow = [];
    ctx.textAlign = "center"; ctx.textBaseline = "top";
    for (i = start; i <= end; i++) {
      var sT = Number(bars[i].t) || 0, dK = istDay(sT);
      var newDay = lastKey === null || dK !== lastKey;
      lastKey = dK;
      if (!newDay) continue;
      dayRow.push(i);
      if (i > start) {
        ctx.save();
        ctx.strokeStyle = "rgba(160,180,205,.16)";
        ctx.setLineDash([3, 5]); ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x(i) - step / 2, padT); ctx.lineTo(x(i) - step / 2, baseY + 22);
        ctx.stroke(); ctx.restore();
      }
    }
    /* date row under the clock row: own spacing, never nudged */
    var lastDate = -1e8, dateSpans = [];
    for (i = 0; i < dayRow.length; i++) {
      var dT = Number(bars[dayRow[i]].t) || 0;
      var full = dayFull(dT);
      ctx.font = "700 9.5px ui-monospace,Consolas,monospace";
      var dw = ctx.measureText(full).width;
      var dx = Math.min(Math.max(x(dayRow[i]), 8 + dw / 2), axisX - dw / 2 - 4);
      if (dx - dw / 2 < lastDate + 10) continue;
      ctx.fillStyle = "#8496ab";
      ctx.fillText(full, dx, baseY + 16);
      lastDate = dx + dw / 2;
      dateSpans.push([dx - dw / 2 - 4, dx + dw / 2 + 4]);
    }
    /* clock row: day opens in white, rest muted; skip instead of shifting */
    var lastRight = -1e8, dPtr = 0;
    for (i = start; i <= end; i++) {
      var isOpen = dPtr < dayRow.length && dayRow[dPtr] === i;
      if (isOpen) dPtr++;
      if (!isOpen && (i - start) % per !== 0) continue;
      var cT = Number(bars[i].t) || 0;
      var hh = hhmm(cT);
      ctx.font = isOpen ? "800 12px ui-monospace,Consolas,monospace" : "700 11.5px ui-monospace,Consolas,monospace";
      var tw = ctx.measureText(hh).width;
      var lx = Math.max(x(i), tw / 2 + 6);
      var hitDate = false;
      for (var dij = 0; dij < dateSpans.length; dij++) {
        if (lx + tw / 2 > dateSpans[dij][0] && lx - tw / 2 < dateSpans[dij][1]) { hitDate = true; break; }
      }
      if (hitDate && !isOpen) continue;
      if (lx - tw / 2 < lastRight + 14) continue;
      if (lx + tw / 2 > axisX - 4) continue;
      ctx.fillStyle = isOpen ? "#eef3fa" : "#9fb0c6";
      ctx.fillText(hh, lx, baseY);
      lastRight = lx + tw / 2;
    }

    /* ---- overlays ----------------------------------------------------- */
    for (i = 0; i < series.length; i++) {
      var sr = series[i];
      ctx.strokeStyle = sr.color; ctx.lineWidth = sr.width || 1.3;
      ctx.setLineDash(sr.dash && sr.dash.length ? sr.dash : []);
      ctx.beginPath();
      for (var k = 0; k < sr.vals.length; k++) {
        var px = x(sr.vals[k][0]), pyy = y(sr.vals[k][1]);
        if (k === 0) ctx.moveTo(px, pyy); else ctx.lineTo(px, pyy);
      }
      ctx.stroke(); ctx.setLineDash([]);
    }

    /* ---- in-range levels: dashed line, tag on the axis ---------------- */
    for (i = 0; i < nearLines.length; i++) {
      L = nearLines[i]; lv = Number(L.price);
      var ly = y(lv);
      if (ly < padT || ly > padT + plotH) continue;
      ctx.save();
      ctx.strokeStyle = L.color || "#8b98ab";
      ctx.setLineDash(L.dash && L.dash.length ? L.dash : [3, 3]);
      ctx.lineWidth = L.width || 1;
      ctx.beginPath(); ctx.moveTo(6, ly); ctx.lineTo(axisX, ly); ctx.stroke();
      ctx.restore();
    }

    /* ---- trade markers ------------------------------------------------ */
    var marks = cfg.markers || [];
    for (i = 0; i < marks.length; i++) {
      var M = marks[i];
      var midx = cfg.tIndex ? cfg.tIndex[M.t] : null;
      if (midx === undefined || midx === null || midx < start || midx > end) continue;
      var mx = x(midx), my = y(Number(M.price));
      ctx.save();
      ctx.strokeStyle = M.color || "#4d8dff";
      ctx.setLineDash([2, 4]); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(mx, padT); ctx.lineTo(mx, padT + plotH); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = M.color || "#4d8dff";
      ctx.beginPath();
      if (M.side === "CE") {
        ctx.moveTo(mx, my + 2); ctx.lineTo(mx - 5, my + 11); ctx.lineTo(mx + 5, my + 11);
      } else if (M.side === "PE") {
        ctx.moveTo(mx, my - 2); ctx.lineTo(mx - 5, my - 11); ctx.lineTo(mx + 5, my - 11);
      } else {
        ctx.arc(mx, my, 3.5, 0, 6.2832);
      }
      ctx.closePath(); ctx.fill();
      if (M.label) {
        ctx.font = "bold 9.5px ui-monospace,Consolas,monospace";
        ctx.textAlign = "center"; ctx.textBaseline = "bottom";
        ctx.fillText(M.label, mx, my - 6);
      }
      ctx.restore();
    }

    /* ---- forecast cone + hollow candles ------------------------------- */
    var fcEnd = end;
    if (S.flags.forecast && cfg.forecast && cfg.forecast.candles && cfg.forecast.candles.length) {
      var fcs = cfg.forecast.candles;
      var fw = Math.max(1.2, Math.min(step * 0.7, 15));
      var fx = 6 + plotW + step * 0.9;
      for (i = 0; i < fcs.length; i++) {
        var fb = fcs[i], fxx = fx + i * step;
        if (fxx > 6 + plotW + 6) break;
        var fo = y(Number(fb.o)), fcl = y(Number(fb.c)), fhi = y(Number(fb.h)), flo = y(Number(fb.l));
        ctx.strokeStyle = C.fc; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(fxx, fhi); ctx.lineTo(fxx, flo); ctx.stroke();
        ctx.strokeRect(fxx - fw / 2, Math.min(fo, fcl), fw, Math.max(1, Math.abs(fcl - fo)));
      }
      fcEnd = end + fcs.length;
    }

    /* ---- last price: line + solid tag --------------------------------- */
    var lastBar = bars[end];
    var lastP = Number(lastBar.c);
    var lastUp = Number(lastBar.c) >= Number(lastBar.o);
    if (isFinite(lastP)) {
      var lpy = y(lastP);
      ctx.strokeStyle = lastUp ? C.up2 : C.down2;
      ctx.setLineDash([2, 3]); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(6, lpy); ctx.lineTo(axisX + 1, lpy); ctx.stroke();
      ctx.setLineDash([]);
    }

    /* ---- axis tags: last price + every level, de-overlapped ----------- */
    var tags = [];
    if (isFinite(lastP)) {
      tags.push({ y: y(lastP), text: num(lastP, 2), solid: lastUp ? C.up : C.down, fg: "#04121a", bold: true });
    }
    for (i = 0; i < farLines.length; i++) {
      L = farLines[i]; lv = Number(L.price);
      tags.push({ y: y(lv), text: (L.label || "") + " " + num(lv, 2), solid: null, fg: L.color || "#9fb0c6" });
    }
    for (i = 0; i < nearLines.length; i++) {
      L = nearLines[i]; lv = Number(L.price);
      if (!L.label) continue;
      tags.push({ y: y(lv), text: L.label + " " + num(lv, 2), solid: null, fg: L.color || "#9fb0c6" });
    }
    tags.sort(function (a, b2) { return a.y - b2.y; });
    var topLim = padT + 8, botLim = padT + plotH - 8;
    for (i = 0; i < tags.length; i++) {
      var ty = Math.max(topLim, Math.min(botLim, tags[i].y));
      if (i > 0 && ty < tags[i - 1].y + 17) ty = tags[i - 1].y + 17;
      tags[i].dy = ty;
    }
    for (i = tags.length - 1; i >= 0; i--) {
      if (tags[i].dy > botLim) tags[i].dy = botLim;
      if (i < tags.length - 1 && tags[i].dy > tags[i + 1].dy - 17) tags[i].dy = tags[i + 1].dy - 17;
      if (tags[i].dy < topLim) tags[i].dy = topLim;
    }
    ctx.save();
    ctx.beginPath(); ctx.rect(axisX + 1, 0, axW, h); ctx.clip();
    for (i = 0; i < tags.length; i++) {
      var T = tags[i];
      ctx.fillStyle = T.solid || "rgba(9,15,23,.94)";
      ctx.fillRect(axisX + 3, T.dy - 8, axW - 9, 16);
      ctx.fillStyle = T.fg;
      ctx.font = (T.bold ? "800 12.5px " : "700 10.5px ") + "ui-monospace,Consolas,monospace";
      ctx.textAlign = "left"; ctx.textBaseline = "middle";
      ctx.fillText(T.text, axisX + 8, T.dy);
    }
    ctx.restore();

    /* ---- crosshair with axis read-outs -------------------------------- */
    var hover = cfg.hover;
    if (hover && hover.x > 6 && hover.x < axisX) {
      var hvIdx = Math.floor((hover.x - 6) / step) + start;
      if (hvIdx >= start && hvIdx <= end) {
        var hx = x(hvIdx);
        ctx.save();
        ctx.strokeStyle = "rgba(233,239,248,.34)";
        ctx.setLineDash([2, 3]); ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(hx, padT); ctx.lineTo(hx, padT + plotH); ctx.stroke();
        if (hover.y > padT && hover.y < padT + plotH) {
          ctx.beginPath(); ctx.moveTo(6, hover.y); ctx.lineTo(axisX, hover.y); ctx.stroke();
        }
        ctx.setLineDash([]);
        var hvPrice = lo + (padT + plotH - hover.y) / plotH * (hi - lo);
        if (hover.y > padT && hover.y < padT + plotH) {
          ctx.fillStyle = "rgba(9,15,23,.96)";
          ctx.fillRect(axisX + 3, hover.y - 8, axW - 9, 16);
          ctx.fillStyle = "#eef3fa";
          ctx.font = "700 11px ui-monospace,Consolas,monospace";
          ctx.textAlign = "left"; ctx.textBaseline = "middle";
          ctx.fillText(num(hvPrice, dec), axisX + 8, hover.y);
        }
        var htTxt = dayFull(bars[hvIdx].t) + "  " + hhmm(bars[hvIdx].t);
        ctx.font = "700 11px ui-monospace,Consolas,monospace";
        var htw = ctx.measureText(htTxt).width + 14;
        var htx = Math.max(6, Math.min(hx - htw / 2, axisX - htw));
        ctx.fillStyle = "rgba(9,15,23,.96)";
        ctx.fillRect(htx, baseY - 3, htw, 30);
        ctx.fillStyle = "#eef3fa";
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText(htTxt, htx + htw / 2, baseY + 6);
        ctx.restore();
      }
    }

    return {
      start: start, end: end, count: count, step: step, plotW: plotW, plotH: plotH,
      padT: padT, x: x, y: y, lo: lo, hi: hi, total: total, fcEnd: fcEnd, axisX: axisX
    };
  }

  /* ------------------------------------------------------------------ */
  /* spot chart                                                          */
  /* ------------------------------------------------------------------ */
  var spotGeom = null, optGeom = null;

  function tIndex() {
    var map = {};
    for (var i = 0; i < S.bars.length; i++) map[S.bars[i].t] = i;
    return map;
  }

  /* ------------------------------------------------------------------ */
  /* TradingView-parity indicators: TBU OR, HalfTrend, OptionMate, URSI   */
  /* ------------------------------------------------------------------ */
  function tvParts() {
    var d = S.tv || {};
    return d.tv || d || {};
  }
  function lastVal(points) {
    if (!points || !points.length) return null;
    for (var i = points.length - 1; i >= 0; i--) {
      var v = Number(points[i] && points[i][1]);
      if (isFinite(v)) return v;
    }
    return null;
  }
  function indSteps() {
    var tv = tvParts(), out = [];
    var tbu = tv.tbu || {};
    if (S.flags.tbu && tbu.available) {
      out.push({ points: tbu.or_close, color: "rgba(56,110,255,.85)", width: 1.3 });
      out.push({ points: tbu.tgt_high, color: "rgba(242,54,69,.72)", width: 1.1, dash: [4, 3] });
      out.push({ points: tbu.tgt_low, color: "rgba(8,153,129,.78)", width: 1.1, dash: [4, 3] });
    }
    var ht = tv.half_trend || {};
    if (S.flags.ht && ht.available && ht.ht_line && ht.ht_line.length) {
      out.push({ points: ht.ht_line, width: 1.6,
                 color: ht.trend === "BULL" ? "rgba(18,185,129,.9)" : "rgba(244,63,94,.9)" });
    }
    var om = tv.optionmate || {};
    if (S.flags.om && om.available && om.trend_decider && om.trend_decider.length) {
      out.push({ points: om.trend_decider, color: "rgba(167,139,250,.85)", width: 1.2, dash: [6, 4] });
    }
    return out;
  }
  function paintIndicators() {
    var el = $("#indStrip");
    if (!el) return;
    var tv = tvParts();
    var tbu = tv.tbu || {}, ht = tv.half_trend || {}, om = tv.optionmate || {};
    var vw = tv.vwap || {}, ur = tv.ursi || {};
    var close = Number(S.lastSpot) || (S.bars.length ? Number(S.bars[S.bars.length - 1].c) : 0);
    var orC = lastVal(tbu.or_close), dec = lastVal(om.trend_decider);
    var htL = lastVal(ht.ht_line), vwap = Number(vw.vwap) || lastVal(vw.points);
    var arsi = lastVal(ur.arsi);
    function chip(name, state, value, tone) {
      return "<span class='ichip " + (tone || (state === "N/A" ? "off" : "")) + "'><em>" + name +
             "</em><b>" + (value || "\u2014") + "</b>" +
             (state ? "<i>" + state + "</i>" : "") + "</span>";
    }
    var out = "";
    if (tbu.available && orC) {
      var tbuSide = close > 0 ? (close > orC ? "BULL" : "BEAR") : "N/A";
      out += chip("TBU OR", tbuSide, num(orC, 2), tbuSide === "BULL" ? "up" : "down");
    } else out += chip("TBU OR", "N/A", "", "off");
    if (ht.available) out += chip("HALFTREND", ht.trend || "N/A", num(htL, 2), ht.trend === "BULL" ? "up" : "down");
    else out += chip("HALFTREND", "N/A", "", "off");
    if (om.available && dec) {
      var omSide = close > 0 ? (close > dec ? "BULL" : "BEAR") : "N/A";
      out += chip("OPTIONMATE", omSide, num(dec, 2), omSide === "BULL" ? "up" : "down");
    } else out += chip("OPTIONMATE", "N/A", "", "off");
    out += vwap ? chip("VWAP", close > vwap ? "ABOVE" : "BELOW", num(vwap, 2), close > vwap ? "up" : "down")
                : chip("VWAP", "N/A", "", "off");
    if (arsi !== null) out += chip("URSI", arsi >= 62 ? "OB" : arsi <= 38 ? "OS" : "MID", num(arsi, 1), arsi >= 62 ? "down" : arsi <= 38 ? "up" : "");
    else out += chip("URSI", "N/A", "", "off");
    el.innerHTML = out;
  }

  function drawSpot() {
    var cv = $("#spotChart");
    if (!cv) return;
    var bars = S.bars || [];
    var f = S.forecast || {};
    var fcCandles = [];
    if (f.available && Array.isArray(f.forecast_12_candles)) {
      fcCandles = f.forecast_12_candles.map(function (c) {
        return Array.isArray(c)
          ? { o: c[1], h: c[2], l: c[3], c: c[4] }
          : { o: c.o, h: c.h, l: c.l, c: c.c };
      }).filter(function (c) { return isFinite(c.o); });
    }
    var levels = [];
    if (S.flags.levels && S.pack) {
      var p = S.pack;
      if (p.or_tgt_high) levels.push({ price: p.or_tgt_high, label: "OR H", color: "rgba(132,148,169,.5)" });
      if (p.or_tgt_low) levels.push({ price: p.or_tgt_low, label: "OR L", color: "rgba(132,148,169,.5)" });
      if (p.flip_levels && p.flip_levels.available) {
        levels.push({ price: p.flip_levels.bullish_flip_price, label: "FLIP \u2191", color: "rgba(18,185,129,.55)", dash: [5, 4] });
        levels.push({ price: p.flip_levels.bearish_flip_price, label: "FLIP \u2193", color: "rgba(244,63,94,.55)", dash: [5, 4] });
      }
    }
    if (S.flags.profile && S.intel) {
      if (S.intel.poc) levels.push({ price: S.intel.poc, label: "POC", color: "rgba(245,181,68,.65)", dash: [3, 3] });
      if (S.intel.vah) levels.push({ price: S.intel.vah, label: "VAH", color: "rgba(34,211,238,.35)", dash: [3, 3] });
      if (S.intel.val) levels.push({ price: S.intel.val, label: "VAL", color: "rgba(34,211,238,.35)", dash: [3, 3] });
    }
    var planMarks = deskLines();
    levels = levels.concat(planMarks.lines);
    var markers = planMarks.markers;
    var empty = $("#spotEmpty");
    if (!bars.length) {
      if (empty) { empty.style.display = "block"; empty.innerHTML = "WAITING FOR THE 5m TAPE<br><span class='dim'>the desk is building bars</span>"; }
      return;
    }
    if (empty) empty.style.display = "none";

    spotGeom = plot(cv, {
      bars: bars,
      count: S.spotView.count,
      end: S.spotView.end,
      vwap: (S.overlays.vwap || {}).points,
      ema21: S.overlays.ema21,
      ema89: S.overlays.ema89,
      profile: (S.flags.profile && S.intel && S.intel.profile_bins) || [],
      lines: levels,
      steps: indSteps(),
      markers: markers,
      forecast: { candles: fcCandles },
      hover: S.hover,
      tIndex: tIndex()
    });

    /* legend */
    var p2 = S.pack || {};
    html("spotLegend",
      "<span style='color:" + C.vwap + "'><i></i>VWAP <b>" + num(p2.vwap, 2) + "</b></span>" +
      "<span style='color:" + C.ema21 + "'><i></i>EMA21 <b>" + num(p2.ema21, 2) + "</b></span>" +
      "<span style='color:" + C.ema89 + "'><i></i>EMA89 <b>" + num(p2.ema89, 2) + "</b></span>" +
      "<span>RSI <b>" + num(p2.rsi, 1) + "</b></span>" +
      "<span>HT <b>" + (p2.ht_trend || "\u2014") + "</b></span>");

    safe(paintIndicators)();

    var chip = $("#fcChip");
    if (chip) {
      if (f.available && fcCandles.length) {
        chip.textContent = "FC " + fcCandles.length + " \u00b7 " + (f.runs || 0) + " PATHS";
        chip.className = "pill g";
      } else {
        chip.textContent = "FC WARMING UP";
        chip.className = "pill a";
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* option chart                                                        */
  /* ------------------------------------------------------------------ */
  function optBars() {
    if (optLiveBars.length) return optLiveBars;
    var p = S.popup;
    if (p && Array.isArray(p.bars) && p.bars.length) return p.bars;
    return [];
  }

  /* Normalise any candle shape the desk emits (t/ts/time, o/open, v/volume). */
  function normBar(c) {
    if (!c || typeof c !== "object") return null;
    var t = c.t !== undefined ? c.t : (c.time !== undefined ? c.time : c.ts);
    var o = c.o !== undefined ? c.o : c.open;
    var h = c.h !== undefined ? c.h : c.high;
    var l = c.l !== undefined ? c.l : c.low;
    var cl = c.c !== undefined ? c.c : c.close;
    var v = c.v !== undefined ? c.v : (c.volume !== undefined ? c.volume : 0);
    if (t === undefined || cl === undefined) return null;
    return { t: Number(t), o: Number(o), h: Number(h), l: Number(l), c: Number(cl), v: Number(v) || 0 };
  }

  function paintOptionMeta() {
    var tape = S.optionTape || {}, st = tape.strike || {};
    if (st.dte_days !== undefined && st.dte_days !== null) {
      var d = Number(st.dte_days);
      S.dte = d;
      var el = $("#optMeta");
      if (el && el.textContent.indexOf("DTE") < 0) el.textContent += "  \u00b7  DTE " + d.toFixed(1) + "d";
      S.dte = d;
    }
  }

  function drawOption() {
    var cv = $("#optChart");
    if (!cv) return;
    var bars = optBars();
    var empty = $("#optEmpty");
    if (!bars.length) {
      if (empty) { empty.style.display = "block"; empty.innerHTML = "NO OPTION TAPE YET<br><span class='dim'>the desk waits for the first real print</span>"; }
      return null;
    }
    if (empty) empty.style.display = "none";
    var p = S.popup || {}, plan = p.plan || {};
    var lines = (p.lines || []).map(function (l) {
      return { price: l.price, label: l.label, color: l.color, dash: l.dash };
    });
    if (!lines.length && plan.entry_ltp) {
      lines.push({ price: plan.entry_ltp, label: "ENTRY", color: "#4d8dff" });
      if (plan.initial_sl_ltp) lines.push({ price: plan.initial_sl_ltp, label: "SL", color: "#f43f5e", dash: [5, 4] });
      if (plan.t1 && plan.t1.ltp) lines.push({ price: plan.t1.ltp, label: "T1", color: "#12b981", dash: [2, 4] });
      if (plan.t2 && plan.t2.ltp) lines.push({ price: plan.t2.ltp, label: "T2", color: "#3ce3a4", dash: [2, 4] });
    }
    /* the same plan, translated onto the contract's premium axis */
    if (S.flags.plan && !lines.length) {
      var dt = deskTrade();
      var dprem = (dt && dt.plan && dt.plan.premium) ? dt.plan.premium : (((S.desk || {}).plan) || {}).premium;
      dprem = dprem || {};
      if (dprem.entry) lines.push({ price: dprem.entry, label: "TBU ENTRY", color: "#4d8dff" });
      if (dprem.stop) lines.push({ price: dprem.stop, label: "SL", color: "#f43f5e", dash: [5, 4] });
      if (dprem.t1) lines.push({ price: dprem.t1, label: "T1", color: "#12b981", dash: [2, 4] });
      if (dprem.t2) lines.push({ price: dprem.t2, label: "T2", color: "#3ce3a4", dash: [2, 4] });
    }
    optGeom = plot(cv, {
      bars: bars,
      count: S.optView.count,
      end: S.optView.end,
      vwap: p.vwap,
      lines: lines,
      hover: S.hoverOpt,
      padB: 40,
      volume: true
    });
    html("optLegend",
      "<span>OPT <b>" + num(bars[bars.length - 1].c, 2) + "</b></span>" +
      "<span style='color:" + C.vwap + "'><i></i>VWAP</span>" +
      "<span class='dim'>\u00b7 " + bars.length + " BARS \u00b7 " + ((p.mode || "\u2014")) + "</span>");
    return optGeom;
  }

  /* ------------------------------------------------------------------ */
  /* day board: points + percent, not just a flashing colour             */
  /* ------------------------------------------------------------------ */
  function paintDayBoard(live) {
    var bars = S.bars || [];
    if (!bars.length) return;
    var day = istDay(bars[bars.length - 1].t);
    var todays = [];
    for (var i = 0; i < bars.length; i++) if (istDay(bars[i].t) === day) todays.push(bars[i]);
    if (!todays.length) return;
    var prev = null;
    for (var j = bars.length - todays.length - 1; j >= 0; j--) {
      if (istDay(bars[j].t) !== day) { prev = bars[j]; break; }
    }
    var spot = Number(live) || Number(todays[todays.length - 1].c);
    if (!isFinite(spot) || spot <= 0) return;
    var hi = 0, lo = Infinity, o = Number(todays[0].o);
    for (var k = 0; k < todays.length; k++) {
      hi = Math.max(hi, Number(todays[k].h) || 0);
      var low = Number(todays[k].l) || 0;
      if (low > 0) lo = Math.min(lo, low);
    }
    if (!isFinite(lo)) lo = 0;
    var box = $("#spotChg"), wrap = box ? box.parentElement : null;
    if (prev && Number(prev.c) > 0) {
      var pc = Number(prev.c), pts = spot - pc, pv = pts / pc * 100;
      txt("spotChg", (pts >= 0 ? "+" : "") + num(pts, 2) + " pts");
      txt("spotPct", (pv >= 0 ? "+" : "") + Number(pv).toFixed(2) + "%");
      txt("spotPrev", "PREV " + num(pc, 2) + " \u00b7 O " + num(o, 2) + " \u00b7 H " + num(hi, 2) + " \u00b7 L " + num(lo, 2));
      if (wrap) wrap.className = "daymove " + (pts > 0 ? "up" : pts < 0 ? "down" : "flat");
    } else {
      txt("spotChg", "C " + num(spot, 2));
      txt("spotPct", "");
      txt("spotPrev", "PREV \u2014");
      if (wrap) wrap.className = "daymove flat";
    }
  }

  function paintOptionDay() {
    var bars = optBars();
    if (!bars.length) return;
    var last = bars[bars.length - 1], day = istDay(last.t), first = null;
    for (var i = 0; i < bars.length; i++) {
      if (istDay(bars[i].t) === day) { first = bars[i]; break; }
    }
    if (!first) return;
    var open = Number(first.o) || Number(first.c) || 0, ltp = Number(last.c) || 0;
    if (!open || !ltp) return;
    var pts = ltp - open, pctv = pts / open * 100;
    txt("optPts", (pts >= 0 ? "+" : "") + num(pts, 2) + " pts");
    txt("optPct", (pv2(pctv)));
    txt("optDay", "OPEN " + num(open, 2));
    var el = $("#optPts"), wrap = el ? el.parentElement : null;
    if (wrap) wrap.className = "daymove " + (pts > 0 ? "up" : pts < 0 ? "down" : "flat");
  }
  function pv2(v) { return (v >= 0 ? "+" : "") + Number(v).toFixed(2) + "%"; }

  /* ------------------------------------------------------------------ */
  /* TBU + HalfTrend desk                                                */
  /* ------------------------------------------------------------------ */
  function deskTrade() {
    var d = S.desk || {};
    return d.open || d.last_trade || null;
  }

  function deskLines() {
    var out = { lines: [], markers: [] };
    if (!S.flags.plan) return out;
    var d = S.desk || {};
    var t = deskTrade();
    var plan = (t && t.plan && t.plan.available) ? t.plan : (d.plan || {});
    if (!plan || !plan.available) return out;
    var entry = Number(plan.entry_index) || 0;
    var stop = Number(plan.stop_index) || 0;
    var t1 = Number(plan.t1_index) || 0;
    var t2 = Number(plan.t2_index) || 0;
    if (entry) out.lines.push({ price: entry, label: "ENTRY", color: "rgba(77,141,255,.8)", dash: [5, 4] });
    if (stop) out.lines.push({ price: stop, label: "SL", color: "rgba(244,63,94,.85)", dash: [3, 3] });
    if (t1) out.lines.push({ price: t1, label: "T1", color: "rgba(18,185,129,.8)", dash: [2, 4] });
    if (t2) out.lines.push({ price: t2, label: "T2", color: "rgba(60,227,164,.6)", dash: [2, 4] });
    if (t && t.tsl_index) out.lines.push({ price: Number(t.tsl_index), label: "TSL", color: "rgba(245,181,68,.9)", dash: [1, 4] });
    if (t && t.entry_ts) {
      out.markers.push({ t: t.entry_ts, price: Number(t.entry_index), side: t.side,
                         label: (t.side || "") + " ENTRY", color: t.side === "CE" ? "#12b981" : "#f43f5e" });
    }
    if (t && t.exit_ts) {
      out.markers.push({ t: t.exit_ts, price: Number(t.exit_index), side: "EXIT",
                         label: "EXIT " + (t.exit_reason || ""), color: "#f5b544" });
    }
    return out;
  }

  function confRow(name, state, value, why, pv) {
    var icon = state === "on" ? "\u2713" : state === "off" ? "\u2715" : "\u2022";
    return "<div class='crow " + state + "'><i class='tick'>" + icon + "</i>" +
      "<span class='nm'>" + esc(name) + "</span>" +
      "<span class='val'>" + esc(value) + "</span>" +
      (pv === null || pv === undefined || !isFinite(pv) ? "" : "<b class='pv'>" + Math.round(pv) + "%</b>") +
      "<span class='why2'>" + esc(why || "") + "</span></div>";
  }

  function paintTrigger(tr, c) {
    var el = $("#deskTrigger");
    if (!el) return;
    tr = tr || {};
    c = c || {};
    var fired = !!tr.fired;
    var side = tr.side || c.side || "";
    var state = String(tr.state || "WAIT");
    var tone = fired ? (side === "CE" ? "up" : "down")
      : (state === "MODEL_VETO" || state === "BOTTOM_HOLD" || state === "TOP_REJECT" || state === "BOTTOM_BREAK" || state === "TOP_BREAK") ? "warn" : "";
    el.className = "dtrig " + tone + (fired ? " fire" : "");
    var lat = Number(tr.latency_ms);
    var latTxt = isFinite(lat) && lat > 0 ? (lat < 1000 ? Math.round(lat) + " ms" : (lat / 1000).toFixed(1) + " s") : "\u2014";
    var head = fired ? ("INSTANT " + esc(side)) : ("TRIGGER \u00b7 " + esc(state.replace(/_/g, " ")));
    el.innerHTML = "<span class='dot'></span><b>" + head + "</b>" +
      "<em>" + esc(tr.note || "waiting for the TBU rails") + "</em>" +
      "<span class='lat'>" + esc(latTxt) + "</span>";
  }

  function dcell(label, idx, prem, extra, klass) {
    if (idx === null || idx === undefined || !isFinite(idx)) return "";
    return "<div class='dcell " + (klass || "") + "'><small>" + esc(label) + "</small>" +
      "<b>" + num(idx, 2) + "</b>" +
      "<em>" + (prem !== null && prem !== undefined && isFinite(prem) ? "\u20b9" + num(prem, 2) : "premium \u2014") +
      (extra ? " \u00b7 " + esc(extra) : "") + "</em></div>";
  }

  function renderJourney(steps) {
    var el = $("#journey");
    if (!el) return;
    var list = steps || [];
    if (!list.length) { el.innerHTML = ""; return; }
    el.innerHTML = list.map(function (s) {
      var st = s.state || "wait";
      var icon = st === "done" ? "\u2713" : st === "active" ? "\u25CF" : st === "blocked" ? "\u2715" : "\u00b7";
      return "<div class='jstep " + st + "'>" +
        "<span class='dot'>" + icon + "</span><span>" + esc(s.label || s.key) + "</span></div>";
    }).join("");
  }

  function paintDesk() {
    var d = S.desk || {};
    var c = d.confirmation || {};
    var plan = d.plan || {};
    var t = deskTrade();
    var st = c.state || (d.reason ? "NO_DATA" : "WAIT");
    var pill = $("#deskPill");
    if (pill) {
      pill.textContent = d.ok === false ? "OFFLINE" : st;
      pill.className = "pill " + (st === "CONFIRMED" ? "g" : st === "ARMED" ? "a" : st === "BLOCKED" ? "r" : "b");
    }
    var pctv = Number(c.percent);
    if (!isFinite(pctv)) pctv = Number(c.score) || 0;
    txt("deskScore", num(Math.round(pctv), 0));
    var pbar = $("#deskPctBar");
    if (pbar) pbar.style.width = Math.max(0, Math.min(100, pctv)) + "%";
    var why = (c.reasons && c.reasons.length) ? c.reasons[0] :
      (d.ok === false ? (d.reason || "desk unavailable") : "waiting for TBU + HalfTrend to agree");
    txt("deskWhy", (c.grade ? c.grade + " \u00b7 " : "") + Math.round(pctv) + "% \u00b7 " + why);
    safe(paintTrigger)(d.trigger || c.trigger, c);

    var tbu = c.tbu || {}, ht = c.halftrend || {}, mv = c.model || {}, vw = c.vwap || {}, oi = c.oi || {};
    var side = c.side || null;
    var comps = {};
    (c.components || []).forEach(function (x) { comps[x.key] = x; });
    var rows = [];
    if (!c.available) {
      rows.push(confRow("TBU", "wait", "N/A", "opening range not published"));
      rows.push(confRow("HALFTREND", "wait", "N/A", "line not published"));
    } else {
      var tbuOk = !!(tbu.breakout && tbu.side);
      rows.push(confRow("TBU", tbuOk ? "on" : "wait",
        (tbu.side || "\u2014") + " \u00b7 OR " + num(tbu.or_close, 2),
        tbu.breakout ? ("BROKE " + num(Math.abs(tbu.distance_pts), 1) + " pts") : "inside range \u00b7 tgt " + num(tbu.tgt_low, 0) + "/" + num(tbu.tgt_high, 0),
        comps.tbu ? comps.tbu.pct : null));
      var hold = ht.hold || {};
      rows.push(confRow("HALFTREND", ht.trend === "BULL" || ht.trend === "BEAR" ? "on" : "wait",
        (ht.trend || "\u2014") + " \u00b7 " + num(ht.line, 2),
        hold.state === "REVERSED" ? "2 closes beyond \u00b7 trend over"
          : hold.state === "WARN" ? "1 close beyond \u00b7 waiting 2nd"
          : (hold.count ? "holding the line" : ((ht.flip_bars_ago !== null && ht.flip_bars_ago !== undefined) ? ("flip " + ht.flip_bars_ago + " bars ago") : "line value")),
        comps.halftrend ? comps.halftrend.pct : null));
    }
    var mstate = mv.state === "AGREE" ? "on" : mv.state === "OPPOSE" ? "off" : "wait";
    rows.push(confRow("MODEL", mstate,
      mv.state === "MISSING" ? "MODEL OUTPUT MISSING" : ((mv.direction || "\u2014") + " " + num(mv.probability_pct, 1) + "% \u00b7 " + (mv.state || "")),
      mv.state === "MISSING" ? "indicator-only confirmation" : (mv.honesty || ""),
      comps.model ? comps.model.pct : null));
    rows.push(confRow("\u0394OI", oi.state === "AGREE" ? "on" : oi.state === "UNWINDING" ? "off" : "wait",
      oi.available ? (pct(oi.doi_pct, 1) + " \u00b7 OI " + num(oi.oi, 0)) : "NO OI TAPE",
      oi.available ? ((Number(oi.doi_pct) || 0) >= 0 ? "build-up on the contract" : "unwinding") : "real strike OI pending",
      comps.oi ? comps.oi.pct : null));
    var vstate = (vw.value && side && vw.side === side) ? "on" : (vw.value ? "off" : "wait");
    rows.push(confRow("VWAP", vstate, num(vw.value, 2), vw.side ? ("price " + (vw.side === "CE" ? "above" : "below")) : "no vwap",
      comps.vwap ? comps.vwap.pct : null));
    if (d.entries && d.entries.block_reason) {
      rows.push(confRow("WINDOW", "wait", d.entries.block_reason.replace(/_/g, " "), d.entries.window || ""));
    }
    html("conf2", rows.join(""));

    var prem = (plan.premium || {});
    var cells = [];
    if (plan.available) {
      var useIdx = t && t.entry_ts ? t : null;
      var en = useIdx ? t.entry_index : plan.entry_index;
      var slp = useIdx ? t.stop_index : plan.stop_index;
      var t1p = useIdx ? t.t1_index : plan.t1_index;
      var t2p = useIdx ? t.t2_index : plan.t2_index;
      var tslp = t && t.tsl_index ? t.tsl_index : plan.tsl_seed_index;
      cells.push(dcell("ENTRY", en, useIdx ? t.entry_premium : prem.entry, plan.side || "", "entry"));
      cells.push(dcell("STOP", slp, prem.stop, num(plan.risk_points, 1) + " pts", "sl"));
      cells.push(dcell("T1", t1p, prem.t1, plan.rr_t1 ? (plan.rr_t1 + "R") : "", "t"));
      cells.push(dcell("T2", t2p, prem.t2, plan.rr_t2 ? (plan.rr_t2 + "R") : "", "t"));
      cells.push(dcell("TRAIL", tslp, null, t && t.t1_done ? "B/E locked" : "HalfTrend", "tsl"));
      cells.push("<div class='dcell'><small>STRIKE</small><b>" + esc((plan.strike || {}).strike || "\u2014") +
        "</b><em>" + esc((plan.strike || {}).contract || "no quote") +
        ((plan.strike || {}).quoted ? "" : " \u00b7 QUOTE PENDING") + "</em></div>");
    } else {
      cells.push("<div class='dcell' style='grid-column:1/-1'><small>PLAN</small><b>WAITING</b>" +
        "<em>" + esc(c.state === "CONFIRMED" ? "confirmation locked \u00b7 building levels" : "entry / SL / T1 / T2 appear after confirmation") + "</em></div>");
    }
    html("dplan", cells.join(""));
    renderJourney(d.journey);

    var stats = d.stats || {};
    var txtStats = (stats.trades || 0) + " trades \u00b7 " + inr(stats.realized_inr || 0) +
      (stats.unrealized_inr ? (" \u00b7 open " + inr(stats.unrealized_inr)) : "");
    txt("deskStats", txtStats);
    cls("deskStats", (stats.realized_inr || 0) >= 0 ? "up" : "down");
    var inv = $("#invoiceBtn");
    if (inv) inv.disabled = !t;

    var trades = (d.trades || []).slice(-4).reverse();
    if (!trades.length) {
      html("deskTrades", "<div class='dtrade' style='cursor:default'><span class='nm'>no closed trade yet \u00b7 the desk records one invoice per exit</span></div>");
    } else {
      html("deskTrades", trades.map(function (row) {
        var net = Number(row.net_inr) || 0;
        return "<div class='dtrade' data-inv='" + esc(row.invoice_no) + "'>" +
          "<span class='no'>" + esc(String(row.invoice_no || "").split("/").pop()) + "</span>" +
          "<span class='side " + String(row.side || "").toLowerCase() + "'>" + esc(row.side) + "</span>" +
          "<span class='nm'>" + esc(row.contract || "") + " \u00b7 " + esc(row.exit_reason || "") + "</span>" +
          "<span class='rs " + (net >= 0 ? "up" : "down") + "'>" + inr(net) + "</span></div>";
      }).join(""));
    }
  }

  /* ------------------------------------------------------------------ */
  /* invoice                                                            */
  /* ------------------------------------------------------------------ */
  function money(v) {
    var n = Number(v);
    if (!isFinite(n)) return "\u2014";
    return "\u20b9" + n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function invoiceHTML(t) {
    var c = t.confirmation || {}, p = t.plan || {};
    var tbu = c.tbu || {}, ht = c.halftrend || {}, mv = c.model || {}, vw = c.vwap || {};
    var booked = t.bookings || [];
    var net = Number(t.net_inr) || 0;
    var side = t.side === "CE" ? "CALL (CE)" : "PUT (PE)";
    var steps = (t.journey || []).map(function (s) {
      return "<div class='jstep " + (s.state || "wait") + "'><span class='dot'>" +
        (s.state === "done" ? "\u2713" : s.state === "active" ? "\u25CF" : "\u00b7") +
        "</span><span>" + esc(s.label || s.key) + "</span></div>";
    }).join("");
    var rows = booked.map(function (b) {
      return "<tr><td>" + esc(new Date((b.ts || 0) * 1000 + 19800000).toISOString().slice(11, 19)) + "</td>" +
        "<td>" + esc(b.reason || "") + "</td>" +
        "<td class='r'>" + num(b.qty, 0) + "</td>" +
        "<td class='r'>" + num(b.index, 2) + "</td>" +
        "<td class='r'>" + money(b.premium) + "</td>" +
        "<td class='r'>" + money(b.gross_inr) + "</td>" +
        "<td class='r'>" + money(b.costs_inr) + "</td>" +
        "<td class='r'>" + money(b.net_inr) + "</td></tr>";
    }).join("");
    return "<div class='top'><div><h2>TRADE INVOICE</h2><small>KRONOS PRO \u00b7 TBU + HALFTREND DESK \u00b7 PAPER</small></div>" +
      "<div style='text-align:right'><div class='no'>" + esc(t.invoice_no || "\u2014") + "</div>" +
      "<button class='closex' id='invClose'>\u2715</button></div></div>" +
      "<div class='meta'>" +
      "<div><small>DATE</small><b>" + esc(t.day || "") + "</b></div>" +
      "<div><small>SYMBOL</small><b>" + esc(t.symbol || "") + "</b></div>" +
      "<div><small>SIDE</small><b>" + esc(side) + "</b></div>" +
      "<div><small>STATUS</small><b>" + (t.exit_ts ? "CLOSED" : "OPEN") + "</b></div>" +
      "<div><small>CONTRACT</small><b>" + esc(t.contract || "\u2014") + "</b></div>" +
      "<div><small>QTY / LOTS</small><b>" + num(t.qty, 0) + " / " + num(t.lots, 0) + "</b></div>" +
      "<div><small>ENTRY</small><b>" + money(t.entry_premium) + "</b></div>" +
      "<div><small>EXIT</small><b>" + (t.exit_premium ? money(t.exit_premium) : "\u2014") + "</b></div>" +
      "</div>" +
      "<div class='why3'>" + (c.reasons || []).map(function (r) { return "<span>" + esc(r) + "</span>"; }).join("") + "</div>" +
      "<div class='sect'><h4>CONFIRMATION SNAPSHOT</h4><table><tr><th>INDICATOR</th><th>STATE</th><th>READING</th></tr>" +
      "<tr><td>TBU</td><td>" + esc((tbu.side || "\u2014") + (tbu.breakout ? " BREAKOUT" : " bias")) + "</td><td>OR " + num(tbu.or_close, 2) + " \u00b7 tgt " + num(tbu.tgt_low, 2) + " / " + num(tbu.tgt_high, 2) + "</td></tr>" +
      "<tr><td>HALFTREND</td><td>" + esc(ht.trend || "\u2014") + "</td><td>line " + num(ht.line, 2) + " \u00b7 flip " + esc(ht.flip_bars_ago === null || ht.flip_bars_ago === undefined ? "\u2014" : ht.flip_bars_ago + " bars") + "</td></tr>" +
      "<tr><td>MODEL</td><td>" + esc(mv.state || "MISSING") + "</td><td>" + esc(mv.state === "MISSING" ? "MODEL OUTPUT MISSING \u00b7 indicator-only" : (mv.direction + " " + num(mv.probability_pct, 1) + "% \u00b7 " + (mv.honesty || ""))) + "</td></tr>" +
      "<tr><td>VWAP</td><td>" + esc(vw.side || "\u2014") + "</td><td>" + num(vw.value, 2) + "</td></tr></table></div>" +
      "<div class='sect'><h4>PRICE-ACTION PLAN (INDEX \u2192 DELTA-MAPPED PREMIUM)</h4><table>" +
      "<tr><th>LEVEL</th><th class='r'>INDEX</th><th class='r'>PREMIUM</th><th>BASIS</th></tr>" +
      "<tr><td>ENTRY</td><td class='r'>" + num(t.entry_index, 2) + "</td><td class='r'>" + money(t.entry_premium) + "</td><td>confirmation close</td></tr>" +
      "<tr><td>STOP</td><td class='r'>" + num(t.stop_index, 2) + "</td><td class='r'>" + money((p.premium || {}).stop) + "</td><td>" + esc(p.basis || "swing \u00b7 VWAP") + "</td></tr>" +
      "<tr><td>T1</td><td class='r'>" + num(t.t1_index, 2) + "</td><td class='r'>" + money((p.premium || {}).t1) + "</td><td>" + num(p.rr_t1, 2) + "R</td></tr>" +
      "<tr><td>T2</td><td class='r'>" + num(t.t2_index, 2) + "</td><td class='r'>" + money((p.premium || {}).t2) + "</td><td>" + num(p.rr_t2, 2) + "R</td></tr>" +
      "</table><div style='font-size:8px;color:var(--dim);margin-top:5px'>Premiums are DELTA_MAPPED from the quoted contract's own delta, never a made-up quote.</div></div>" +
      "<div class='sect'><h4>BOOKINGS</h4><table><tr><th>TIME IST</th><th>REASON</th><th class='r'>QTY</th><th class='r'>INDEX</th><th class='r'>PREMIUM</th><th class='r'>GROSS</th><th class='r'>COSTS</th><th class='r'>NET</th></tr>" +
      (rows || "<tr><td colspan='8'>open \u00b7 nothing booked yet</td></tr>") + "</table></div>" +
      "<div class='totals'>" +
      "<div><small>GROSS</small><b>" + money(t.gross_inr) + "</b></div>" +
      "<div><small>COSTS</small><b>" + money(t.costs_inr) + "</b></div>" +
      "<div><small>NET P&amp;L</small><b style='color:" + (net >= 0 ? "var(--up2)" : "var(--down2)") + "'>" + money(net) + "</b></div>" +
      "<div><small>MFE / MAE</small><b>" + num(t.mfe_points, 1) + " / " + num(t.mae_points, 1) + " pts</b></div>" +
      "</div>" +
      "<div class='sect'><h4>TRADE JOURNEY</h4><div class='journey'>" + steps + "</div></div>" +
      "<div class='foot'><span>\u26a0 PAPER INVOICE \u2014 no exchange order was placed. One position at a time, per-trade stop, no daily loss lock on this desk. Generated " + esc(t.closed_at_ist || "") + ".</span>" +
      "<button class='tbtn' id='invPrint'>PRINT</button></div>";
  }

  function openInvoice(trade) {
    if (!trade) return;
    var modal = $("#invModal"), sheet = $("#invSheet");
    if (!modal || !sheet) return;
    S.invOpen = trade;
    sheet.innerHTML = invoiceHTML(trade);
    modal.hidden = false;
    var close = $("#invClose");
    if (close) close.addEventListener("click", closeInvoice);
    var print = $("#invPrint");
    if (print) print.addEventListener("click", function () { window.print(); });
  }
  function closeInvoice() {
    var modal = $("#invModal");
    if (modal) modal.hidden = true;
    S.invOpen = null;
  }

  /* ------------------------------------------------------------------ */
  /* render loop                                                         */
  /* ------------------------------------------------------------------ */
  var dirty = true, frames = 0, draws = 0;
  function markDirty() { dirty = true; }
  function frame() {
    frames++;
    if (dirty) {
      dirty = false;
      draws++;
      safe(drawSpot)();
      safe(drawOption)();
    }
    requestAnimationFrame(frame);
  }

  /* ------------------------------------------------------------------ */
  /* SSE live stream                                                     */
  /* ------------------------------------------------------------------ */
  var es = null;
  function openStream() {
    if (es) { try { es.close(); } catch (e) {} es = null; }
    var mygen = S.gen;
    try {
      es = new EventSource("/api/kronos/live-stream?symbol=" + encodeURIComponent(S.symbol));
    } catch (e) { return; }
    es.addEventListener("tick", function (ev) {
      if (mygen !== S.gen) return;
      var d;
      try { d = JSON.parse(ev.data); } catch (e) { return; }
      S.live = d;
      S.liveAt = performance.now();
      S.streamOk = !!d.socket_connected;
      if (d.tick_seq) {
        S.rateSamples.push({ t: performance.now(), seq: d.tick_seq });
        if (S.rateSamples.length > 12) S.rateSamples.shift();
      }
      safe(applyLive)(d);
      markDirty();
    });
    es.onerror = function () {
      S.streamOk = false;
      safe(paintHealth)();
      /* EventSource retries on its own; the fast-tick poll covers the gap. */
    };
  }

  function applyLive(d) {
    var spot = (d.spot || {}), opt = (d.option || {});
    /* forming spot bar upsert */
    if (spot.bar && spot.bar.t) upsertBar(S.bars, spot.bar);
    if (spot.ltp) {
      S.lastSpot = spot.ltp;
      var el = $("#spotLtp");
      if (el) {
        el.textContent = num(spot.ltp, 2);
        el.setAttribute("data-v", spot.ltp);
      }
      if (spot.bar) {
        txt("spotOHLC", "O " + num(spot.bar.o, 2) + "  H " + num(spot.bar.h, 2) +
          "  L " + num(spot.bar.l, 2) + "  C " + num(spot.bar.c, 2) + "  \u00b7 " + (spot.countdown_sec || 0) + "s");
      }
      paintDayBoard(spot.ltp);
    }
    if (opt.ltp) {
      var oe = $("#optLtp");
      if (oe) oe.textContent = num(opt.ltp, 2);
      S.lastOpt = opt.ltp;
      paintOptionDay();
      txt("optMeta", "SPOT " + num(S.lastSpot, 2) + "  \u00b7  \u0394 " + num(opt.delta, 2) +
        "  \u00b7  IV " + num((opt.iv || 0) * 100, 1) + "%  \u00b7  SPR " + num(opt.spread_pct, 2) + "%" +
        (S.dte !== null && S.dte !== undefined ? "  \u00b7  DTE " + Number(S.dte).toFixed(1) + "d" : ""));
      txt("optDelta", num(opt.delta, 2));
      txt("optIv", num((opt.iv || 0) * 100, 1) + "%");
      txt("optSpread", num(opt.spread_pct, 2) + "%");
      txt("optCountdown", (opt.countdown_sec || 0) + "s");
      txt("optName", opt.contract || "\u2014");
      txt("optTitle", (opt.contract || "\u2014"));
      if (opt.bar) upsertBar(optBarsRaw(), opt.bar);
      if (d.live_pnl !== undefined) {
        txt("optPnl", inr(d.live_pnl));
        cls("optPnl", d.live_pnl > 0 ? "up" : (d.live_pnl < 0 ? "down" : ""));
      }
      if (d.qty_open) txt("optQty", d.qty_open + " qty");
    }
    if (d.tsl_price) {
      var tsl = $("#planLive");
      if (tsl) tsl.setAttribute("data-tsl", d.tsl_price);
    }
    paintHealth();
  }

  var optLiveBars = [];
  function optBarsRaw() { return optLiveBars; }

  function upsertBar(arr, bar) {
    if (!arr || !bar || !bar.t) return;
    var last = arr[arr.length - 1];
    if (last && last.t === bar.t) {
      arr[arr.length - 1] = bar;
    } else if (!last || bar.t > last.t) {
      arr.push(bar);
      if (arr.length > 600) arr.shift();
    } else {
      for (var i = arr.length - 1; i >= 0; i--) {
        if (arr[i].t === bar.t) { arr[i] = bar; return; }
        if (arr[i].t < bar.t) return;
      }
    }
  }

  function feedAgeMs(d) {
    if (!d) return null;
    var a = Number(d.age_ms);
    if (isFinite(a) && Math.abs(a) < 3600000) return a;
    var last = Number(d.last_trade_ts_ms);
    if (isFinite(last) && last > 0) {
      /* Upstox LTT can arrive as seconds or milliseconds. */
      return last > 1e11 ? Date.now() - last : Date.now() - last * 1000;
    }
    return null;
  }

  function paintHealth() {
    var now = performance.now();
    var silent = S.liveAt ? now - S.liveAt : null;
    var dead = !S.live || silent === null || silent > 4000;
    var pulse = $("#pulse");
    if (pulse) pulse.className = "pulse" + (dead ? " dead" : "");
    txt("pState", dead ? "STALE" : "LIVE");
    var d = S.live || {};
    var age = feedAgeMs(d);
    txt("pAge", age !== null ? Math.round(age) + " ms" : (silent === null ? "\u2014" : Math.round(silent) + " ms"));
    var banner = $("#feedBanner");
    if (banner) {
      var down = !d.socket_connected || (age !== null && age > 5000);
      banner.hidden = !down;
      if (down) {
        txt("feedWhy", d.socket_connected === false
          ? "the Upstox socket is closed \u2014 last print " + (age !== null ? Math.round(age / 1000) + "s ago" : "never")
          : "the feed is stale \u2014 last print " + (age !== null ? Math.round(age / 1000) + "s ago" : "unknown"));
      }
    }
    txt("pSock", d.socket_connected ? "UP" : (d.socket_connected === false ? "DOWN" : "\u2014"));
    txt("pRtt", S.rtt ? Math.round(S.rtt) + " ms" : "\u2014");
    var rate = 0;
    if (S.rateSamples.length > 1) {
      var a = S.rateSamples[0], z = S.rateSamples[S.rateSamples.length - 1];
      var dt = (z.t - a.t) / 1000;
      if (dt > 0.2) rate = Math.max(0, (z.seq - a.seq) / dt);
    }
    txt("pRate", rate ? Math.round(rate).toString() : (d.tick_seq ? "\u2014" : "0"));
  }

  /* ------------------------------------------------------------------ */
  /* panels                                                              */
  /* ------------------------------------------------------------------ */
  function paintSignal() {
    var sm = (S.tape || {}).state_machine || {}, pack = (S.tape || {}).pack || {};
    S.state = sm; S.pack = pack;
    var verdict = sm.verdict || sm.state || "\u2014";
    txt("sigVerdict", String(verdict).length > 22 ? String(verdict).slice(0, 22) + "\u2026" : verdict);
    txt("sigBasis", sm.side_basis ? ("SIDE " + sm.side + " \u00b7 " + sm.side_basis) : "NO SIDE");
    txt("sigScore", num(sm.score, 0));
    var sb = $("#brainScoreBar");
    if (sb) sb.style.width = Math.max(0, Math.min(100, Number(sm.score) || 0)) + "%";
    txt("brainGrade", (sm.grade || "\u2014") + " \u00b7 " + num(sm.score, 0) + "/100");
    txt("brainState", sm.state || "\u2014");
    txt("brainVerdict", (sm.side ? sm.side + " \u00b7 " : "") + (sm.verdict || ""));
    var pill = $("#brainSide");
    if (pill) {
      pill.textContent = sm.side || "\u2014";
      pill.className = "pill " + (sm.side === "CE" ? "g" : sm.side === "PE" ? "r" : "b");
    }
    var sp = $("#sigPill");
    if (sp) {
      sp.textContent = sm.state || "\u2014";
      sp.className = "pill " + (sm.state === "TRADE" || sm.state === "ARMED" ? "g" : sm.state === "WAIT" ? "a" : "b");
    }
    var br = sm.score_breakdown || {};
    txt("sigBreak", num(br.structure, 0) + " / " + num(br.structure_max, 0) + "  \u00b7  " +
      num(br.option, 0) + " / " + num(br.option_max, 0));
    var tiers = sm.tiers || {};
    if (tiers.available && tiers.p1) {
      txt("sigTier", "P1 " + num(tiers.p1.score, 0) + " \u00b7 P2 " + num((tiers.p2 || {}).score, 0) +
        " \u00b7 " + num((tiers.weights || {}).P1 * 100, 0) + "/" + num((tiers.weights || {}).P2 * 100, 0));
    } else txt("sigTier", "\u2014");
    var dg = sm.dual_gate || {};
    txt("sigDual", dg.available ? (dg.state + " \u00b7 " + num(dg.agreement, 0) + "%") : (dg.reason || "\u2014"));
    var iv = sm.iv_shield || {};
    txt("sigIv", iv.available ? (iv.state + (iv.dispersion_pct !== null ? " \u00b7 " + num(iv.dispersion_pct, 1) + "%" : "")) : (iv.reason || "\u2014"));
    var pr = sm.prediction || {};
    txt("sigPred", pr.available ? (pr.tier + " \u00b7 " + pr.band) : (pr.reason || "\u2014"));
    var bl = sm.blockers || [];
    html("sigBlockers", bl.slice(0, 8).map(function (b) { return "<span>" + b + "</span>"; }).join(""));

    /* structure card */
    txt("structVwap", num(pack.vwap, 2) + " / " + num(pack.ema21, 2));
    txt("structRsi", num(pack.rsi, 1) + " / " + (pack.ht_trend || "\u2014"));
    txt("structOr", num(pack.or_tgt_high, 2) + " / " + num(pack.or_tgt_low, 2));
    if (pack.flip_levels && pack.flip_levels.available) {
      txt("structFlip", num(pack.flip_levels.bullish_flip_price, 2) + " / " + num(pack.flip_levels.bearish_flip_price, 2));
    }
    /* forecast chip */
    var f = (S.tape || {}).forecast || {};
    S.forecast = f;
  }

  function paintModelPicker(models) {
    models = models || [];
    var el = $("#modelPick");
    if (el) {
      el.innerHTML = models.map(function (m) {
        var key = m.role || m.name || "model";
        var on = !!S.modelPick[key];
        return "<button data-role='" + esc(key) + "' class='" + (on ? "on" : "") + "'>" +
          esc(m.name || key) + "<small>" + (m.model_loaded ? "LIVE" : (m.state || "NO WEIGHT")) + "</small></button>";
      }).join("");
    }
    var picked = models.filter(function (m) { return !!S.modelPick[m.role || m.name || "model"]; });
    var loaded = picked.filter(function (m) { return !!m.model_loaded; });
    var note = $("#modelPickNote");
    if (note) {
      note.textContent = S.modelApplied
        ? (picked.length + " model" + (picked.length === 1 ? "" : "s") + " applied \u00b7 direction only")
        : (picked.length ? (picked.length + " selected \u00b7 tap DONE") : "no model selected \u00b7 tap a model, then DONE");
    }
    var board = $("#modelDirBoard");
    var showBoard = !!S.modelApplied;
    if (board) board.hidden = !showBoard;
    var rowsEl = $("#models");
    if (rowsEl) rowsEl.style.display = (showBoard && !S.modelShowDetail) ? "none" : "";
    var showBtn = $("#modelShow");
    if (showBtn) { showBtn.hidden = !showBoard; showBtn.textContent = S.modelShowDetail ? "HIDE" : "DETAIL"; }
    if (!showBoard || !board) return;

    var bull = 0, bear = 0, count = 0, names = [];
    loaded.forEach(function (m) {
      var b = Number(m.bullish_pct), s = Number(m.bearish_pct);
      if (!isFinite(b) || !isFinite(s)) {
        var pr = Number(m.probability_pct) || 0;
        var up = String(m.direction || "").toUpperCase().indexOf("BULL") >= 0;
        b = up ? pr : 100 - pr;
        s = 100 - b;
      }
      bull += b; bear += s; count++;
      names.push(m.name || m.role || "MODEL");
    });
    if (!count) {
      board.innerHTML = "<div class='row'><span>MODEL</span><b style='font-size:13px'>OUTPUT MISSING</b></div>" +
        "<small>the selected model has no loaded weights \u00b7 indicator-only desk</small>";
      return;
    }
    bull /= count; bear /= count;
    var upSide = bull >= bear;
    board.innerHTML =
      "<div class='row'><span>UPSIDE</span><b class='up'>" + num(bull, 1) + "%</b></div>" +
      "<div class='mbar'><i style='width:" + Math.max(0, Math.min(100, bull)) + "%'></i>" +
      "<s style='width:" + Math.max(0, Math.min(100, bear)) + "%'></s></div>" +
      "<div class='row'><span>DOWNSIDE</span><b class='down'>" + num(bear, 1) + "%</b></div>" +
      "<small>" + esc(names.join(" + ")) + " \u00b7 " + (upSide ? "UPSIDE" : "DOWNSIDE") + " bias \u00b7 indicator desk stays priority</small>";

    /* the KPI board follows the selected model, not whichever row is first */
    txt("modelPct", num(Math.max(bull, bear), 1) + "%");
    txt("modelDir", upSide ? "UPSIDE" : "DOWNSIDE");
    cls("modelDir", "pill " + (upSide ? "g" : "r"));
    txt("modelWhy", names.join(" + ") + " \u00b7 direction only");
  }

  function paintZeroLag() {
    var zl = ((S.tv || {}).zero_lag) || {};
    var conf = zl.confluence || {};
    txt("zlAgree", (conf.agreement_pct !== undefined ? num(conf.agreement_pct, 0) + "% " + (conf.bias || "") : "\u2014"));
    var b = $("#zlBull"), s = $("#zlBear");
    if (b) b.style.width = Math.max(0, Math.min(100, Number(conf.bull_pct) || 0)) + "%";
    if (s) s.style.width = Math.max(0, Math.min(100, Number(conf.bear_pct) || 0)) + "%";
    var early = zl.early || {};
    txt("zlEarly", early.available ? (early.state + " \u00b7 " + (early.label || "")) : "\u2014");
    var tier = $("#zlTier");
    if (tier) {
      tier.textContent = zl.tier || "WAIT";
      tier.className = "pill " + (zl.tier === "FIRE" ? "g" : zl.tier === "WAIT" ? "a" : "b");
    }
    var inds = zl.indicators || [];
    if (!inds.length) {
      html("zlRows", "<div class='zrow'><div class='t'>confluence warming up</div>" +
        "<div class='r'>\u2014</div><div class='d'>the five priority indicators publish on the next 5m close</div></div>");
      return;
    }
    var rows = inds.map(function (r) {
      var w = Math.round(Number(r.weight) || 0);
      var bars = "";
      for (var i = 0; i < 5; i++) bars += "<i class='" + (i < w ? "on" : "") + "'></i>";
      var side = r.vote || r.side || "\u2014";
      return "<div class='zrow'>" +
        "<div class='t'>" + (r.label || r.key) + "</div>" +
        "<div class='r'>" + side + "</div>" +
        "<div class='wbars'>" + bars + "</div><div class='r'>w" + w + "</div>" +
        "<div class='d'>" + (r.detail || "") + "</div></div>";
    });
    html("zlRows", rows.join(""));
  }

  function paintModels() {
    var a = S.audit || {};
    var models = a.models || [];
    var loaded = models.filter(function (m) { return m.model_loaded; }).length;
    txt("modelCount", loaded + " / " + models.length);
    var dec = a.decision || {};
    txt("auditDecision", dec.state || "\u2014");
    txt("modelPct", loaded ? num(models[0].probability_pct, 0) + "%" : "\u2014");
    txt("modelDir", loaded ? (models[0].direction || "\u2014") : "WAITING");
    cls("modelDir", "pill " + (loaded ? "g" : "a"));
    txt("modelWhy", loaded ? "inference " + num(models[0].inference_ms, 0) + " ms" : (dec.state || "model inference pending"));
    var p = $("#auditPill");
    if (p) {
      p.textContent = (a.feed_status || {}).status || "\u2014";
      p.className = "pill " + ((a.feed_status || {}).ok ? "g" : "r");
    }
    var rows = models.map(function (m) {
      var bull = Number(m.bullish_pct) || 50, bear = Number(m.bearish_pct) || 50;
      var ok = !!m.model_loaded;
      return "<div class='mrow'>" +
        "<div class='top'><span class='nm'>" + (m.name || m.role) + "</span>" +
        "<span class='pill " + (ok ? "g" : "a") + "'>" + (ok ? "LIVE" : "NO WEIGHT") + "</span></div>" +
        "<div class='meta'><span>" + (m.parameters || "") + "</span><span>" + (m.interval || "") + "</span>" +
        "<span>" + (m.bars || 0) + " bars</span><span>" + (m.model_loaded ? num(m.inference_ms, 0) + " ms" : "0 ms") + "</span>" +
        "<span>" + (m.input_verified ? "input \u2713" : "input \u2717") + "</span></div>" +
        "<div class='bbar'><i class='b' style='width:" + bull + "%'></i><i class='s' style='width:" + bear + "%'></i></div>" +
        "<div class='why'>" + (ok ? (m.direction || "") + " \u00b7 " + (m.state || "") : (m.state || "WAITING_FOR_MODEL_INFERENCE") + " \u00b7 " + (m.reason || "")) + "</div>" +
        "</div>";
    });
    html("models", rows.join(""));
    safe(paintModelPicker)(models);

    var s = a.sanitizer || {};
    html("sanit", [
      ["FRAMES", num(s.frames_received, 0)],
      ["DUP DROPPED", num(s.duplicates_dropped, 0)],
      ["REJECTED", num(s.corrupt_frames_rejected, 0)],
      ["P95 LATENCY", num(s.sanitize_latency_p95_us, 0) + " \u00b5s"]
    ].map(function (r) { return "<div><small>" + r[0] + "</small><b>" + r[1] + "</b></div>"; }).join(""));

    var matrix = a.matrix || [];
    var verified = matrix.filter(function (r) { return r.verified; }).length;
    html("integrity",
      "<span>VERIFIED <b>" + verified + "</b>/" + matrix.length + "</span>" +
      "<span>AGE <b>" + num((a.feed_status || {}).age_ms, 0) + " ms</b></span>" +
      "<span>ERRORS <b>" + S.errors + "</b></span>");

    var log = (a.log || []).slice(-4);
    html("logStream", log.map(function (l) {
      var c = l.level === "ERROR" ? "e" : (l.level === "WARN" ? "w" : "");
      return "<span class='" + c + "'>" + (l.ts || "").slice(11, 19) + " " + (l.message || "") + "</span>";
    }).join("") || "<span class='dim'>feed clean \u00b7 no warnings</span>");
  }

  function paintPlan() {
    var p = S.popup || {}, plan = p.plan || {}, hd = p.header || {};
    var pill = $("#planPill");
    if (pill) {
      pill.textContent = p.mode || "\u2014";
      pill.className = "pill " + (plan.available ? "g" : "a");
    }
    txt("planContract", (plan.contract || hd.contract || "\u2014") + (plan.strike ? " \u00b7 " + num(plan.strike, 0) : ""));
    var live = (S.live && S.live.option && S.live.option.ltp) || (S.live && S.live.tsl_price) || null;
    txt("planLive", plan.entry_ltp ? (num(plan.entry_ltp, 2) + " \u2192 " + num(live || plan.live_tsl_ltp, 2)) : "\u2014");
    txt("planRisk", plan.available ? (inr(plan.risk_inr) + " / " + inr(plan.outlay_inr)) : "\u2014");
    txt("planRail", plan.available ? (inr(plan.rail_inr) + (plan.rail_ok ? " \u00b7 OK" : " \u00b7 OVER")) : "\u2014");
    txt("planNote", p.note || "");
    var stages = (plan.stages || []).map(function (s, i) {
      return "<div class='zrow'><div class='t'>STAGE " + (s.stage !== undefined ? s.stage : i) + "</div>" +
        "<div class='r'>" + num(s.trigger_ltp, 2) + "</div>" +
        "<div class='d'>trigger " + inr(s.trigger_pnl_inr) + " \u00b7 stop " + num(s.stop_ltp, 2) + "</div></div>";
    });
    html("stages", stages.join(""));

    /* plan strip */
    var cells = [];
    function cell(k, label, price, extra, klass) {
      if (price === null || price === undefined) return "";
      return "<div class='pcell " + (klass || "") + "'><small>" + label + "</small><b>" + num(price, 2) + "</b><em>" + (extra || "") + "</em></div>";
    }
    cells.push(cell("e", "ENTRY", plan.entry_ltp, plan.lots ? plan.lots + " lot \u00b7 " + plan.qty + "q" : "", "entry"));
    cells.push(cell("s", "INITIAL SL", plan.initial_sl_ltp, plan.sl_points ? num(plan.sl_points, 2) + " pts" : "", "sl"));
    cells.push(cell("t", "LIVE TSL", plan.live_tsl_ltp, "trail", ""));
    if (plan.t1) cells.push(cell("1", "T1", plan.t1.ltp, inr(plan.t1.pnl_inr), "t"));
    if (plan.t2) cells.push(cell("2", "T2", plan.t2.ltp, inr(plan.t2.pnl_inr), "t"));
    if (plan.runner) cells.push(cell("r", "RUNNER", plan.runner.ltp, inr(plan.runner.pnl_inr), "t"));
    html("optPlan", cells.join(""));

    var mode = p.mode || "\u2014";
    var mp = $("#optModePill");
    if (mp) {
      mp.textContent = mode + (p.source ? " \u00b7 " + p.source : "");
      mp.className = "pill " + (mode === "LIVE" ? "g" : "a");
    }
    txt("optTag", p.source || mode);
  }

  function paintBook() {
    var m = S.mode || {}, hud = m.live_hud || {};
    var cut = m.cutoff || {};
    txt("bookMode", m.paper_mode === false ? "LIVE" : "PAPER");
    cls("bookMode", "pill " + (m.paper_mode === false ? "r" : "g"));
    txt("bookCap", inr(m.paper_capital !== undefined ? m.paper_capital : hud.capital));
    txt("bookReal", inr(hud.realized_today));
    cls("bookReal", hud.realized_today > 0 ? "up" : (hud.realized_today < 0 ? "down" : ""));
    txt("bookTrades", hud.trades_today !== undefined ? hud.trades_today : "\u2014");
    var open = (m.paper_mode === false ? hud.open_trade : null) || (S.live && S.live.active_trade_state);
    txt("bookOpen", open && open !== "WATCHING" ? String(open) : "FLAT");
    txt("bookLock", hud.daily_lock ? "LOCKED" : "OPEN");
    cls("bookLock", hud.daily_lock ? "down" : "up");
    txt("bookWindow", cut.new_entries_allowed ? ("ENTRIES \u2192 " + (cut.entry_cutoff_ist || "")) : (cut.reason || "CLOSED"));
    var cm = $("#chipMode");
    if (cm) {
      cm.className = "chip " + (m.paper_mode === false ? "bad" : "ok");
      cm.querySelector("span").textContent = (m.paper_mode === false ? "LIVE" : "PAPER") + " " + inr(m.paper_capital);
    }
    var cs = $("#chipSession");
    if (cs) {
      cs.className = "chip ok";
      cs.querySelector("span").textContent = "SESSION " + ((S.tape || {}).session || "\u2014");
    }
    var cc = $("#chipCutoff");
    if (cc) {
      cc.className = "chip " + (cut.new_entries_allowed ? "ok" : "warn");
      cc.querySelector("span").textContent = cut.new_entries_allowed ? "ENTRIES OPEN" : (cut.badge || "CLOSED");
    }
  }

  function paintStructure() {
    var it = S.intel || {};
    txt("structProfile", num(it.poc, 2) + " / " + num(it.vah, 2) + " / " + num(it.val, 2));
    txt("structVA", num(it.value_area_pct, 1) + "% \u00b7 ATR " + num(it.atr, 2));
    var p = S.pack || {};
    txt("structFlip", (p.flip_levels && p.flip_levels.available)
      ? num(p.flip_levels.bullish_flip_price, 2) + " / " + num(p.flip_levels.bearish_flip_price, 2)
      : "\u2014");
  }

  /* ------------------------------------------------------------------ */
  /* data loaders                                                        */
  /* ------------------------------------------------------------------ */
  function setBars(bars) {
    S.bars = bars || [];
    S.spotView.end = null;
  }

  var loaders = [];
  function startLoaders() {
    loaders.forEach(function (f) { f(); });
    loaders = [];
    var mygen = S.gen;
    loaders.push(loop(function () {
      if (mygen !== S.gen) return Promise.resolve();
      return J("/api/kronos/tape?symbol=" + S.symbol + "&tf=" + S.tf).then(function (d) {
        if (mygen !== S.gen) return;
        S.tape = d;
        S.overlays = d.overlays || {};
        setBars(d.bars || []);
        S.spotView.end = null;
        safe(paintDayBoard)();
        if (d.forecast) S.forecast = d.forecast;
        safe(paintSignal)();
        safe(paintStructure)();
        safe(paintBook)();
        markDirty();
      });
    }, 2500));
    loaders.push(loop(function () {
      if (mygen !== S.gen) return Promise.resolve();
      return J("/api/kronos/tv?symbol=" + S.symbol + "&tf=" + S.tf).then(function (d) {
        if (mygen !== S.gen) return;
        S.tv = d;
        S.popup = d.popup || null;
        var popBars = (S.popup && S.popup.bars) ? S.popup.bars : [];
        if (popBars.length > optLiveBars.length) optLiveBars = popBars.slice();
        safe(paintZeroLag)();
        safe(paintPlan)();
        markDirty();
      });
    }, 4000));
    loaders.push(loop(function () {
      if (mygen !== S.gen) return Promise.resolve();
      return J("/api/kronos/desk?symbol=" + S.symbol + "&tf=" + S.tf + "&side=" + S.deskFilter).then(function (d) {
        if (mygen !== S.gen) return;
        S.desk = d;
        safe(paintDesk)();
        markDirty();
      });
    }, 3000));
    loaders.push(loop(function () {
      if (mygen !== S.gen) return Promise.resolve();
      return J("/api/model-audit").then(function (d) {
        if (mygen !== S.gen) return;
        S.audit = d;
        paintModels();
      });
    }, 3000));
    loaders.push(loop(function () {
      if (mygen !== S.gen) return Promise.resolve();
      return Promise.all([J("/api/trade/mode"), J("/api/ledger")]).then(function (r) {
        if (mygen !== S.gen) return;
        S.mode = r[0] || {};
        S.ledger = r[1] || {};
        paintBook();
      });
    }, 6000));
    loaders.push(loop(function () {
      if (mygen !== S.gen) return Promise.resolve();
      return J("/api/chart-intelligence?symbol=" + S.symbol).then(function (d) {
        if (mygen !== S.gen) return;
        S.intel = d;
        paintStructure();
        markDirty();
      });
    }, 5000));
    loaders.push(loop(function () {
      if (mygen !== S.gen) return Promise.resolve();
      if (performance.now() - S.liveAt > 2500) {
        return J("/api/fast-tick?symbol=" + S.symbol).then(function (d) {
          if (mygen !== S.gen || !d || !d.ok) return;
          S.live = {
            spot: { ltp: d.spot_ltp, bar: d.forming_spot_bar },
            option: { ltp: d.opt_ltp, contract: d.opt_contract, bar: d.forming_opt_bar },
            socket_connected: d.socket, tick_seq: d.tick_seq,
            age_ms: feedAgeMs({ last_trade_ts_ms: d.last_trade_ts_ms })
          };
          safe(applyLive)(S.live);
          markDirty();
        });
      }
      return Promise.resolve();
    }, 500));
    loaders.push(loop(function () {
      /* The live contract's own real option candles: the popup tape can be a
         thin last-setup replay, this one always tracks the streaming strike. */
      if (mygen !== S.gen) return Promise.resolve();
      return J("/api/kronos/option?symbol=" + S.symbol + "&tf=" + S.tf).then(function (d) {
        if (mygen !== S.gen || !d) return;
        S.optionTape = d;
        var candles = (d.option_candles || []).map(normBar).filter(function (b) {
          return b && isFinite(b.t) && isFinite(b.c);
        });
        if (candles.length > optLiveBars.length) {
          optLiveBars = candles;
          S.optView.end = null;
        }
        paintOptionMeta();
        markDirty();
      });
    }, 5000));
    loaders.push(loop(function () {
      if (mygen !== S.gen) return Promise.resolve();
      return J("/api/ping");
    }, 3000));
    /* The charts must repaint even if a single panel paint throws, so the
       1 s heartbeat always asks for a frame as well. */
    loaders.push(loop(function () { safe(paintHealth)(); markDirty(); }, 1000));
  }

  function stopLoaders() { loaders.forEach(function (f) { if (typeof f === "function") f(); }); }

  /* ------------------------------------------------------------------ */
  /* interactions                                                        */
  /* ------------------------------------------------------------------ */
  function bindChart(cv, view, hoverKey, lenFn) {
    cv.addEventListener("wheel", function (e) {
      e.preventDefault();
      var bar = view.count > 60 ? 8 : 3;
      view.count = Math.max(24, Math.min(320, view.count + (e.deltaY > 0 ? bar : -bar)));
      markDirty();
    }, { passive: false });

    var drag = null;
    cv.addEventListener("pointerdown", function (e) {
      cv.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, startEnd: view.end };
      cv.style.cursor = "grabbing";
    });
    cv.addEventListener("pointermove", function (e) {
      var r = cv.getBoundingClientRect();
      var h = { x: e.clientX - r.left, y: e.clientY - r.top };
      S[hoverKey] = h;
      if (drag) {
        var geom = hoverKey === "hover" ? spotGeom : optGeom;
        if (geom) {
          var barsPerPx = geom.count / geom.plotW;
          var shift = Math.round((e.clientX - drag.x) * barsPerPx);
          var total = lenFn ? lenFn() : S.bars.length;
          var target = drag.startEnd === null ? (total - 1) : drag.startEnd;
          view.end = Math.max(geom.count - 1, Math.min(total - 1, target - shift));
        }
      }
      paintCrosshair(cv, h, hoverKey);
      markDirty();
    });
    cv.addEventListener("pointerup", function (e) {
      drag = null;
      cv.style.cursor = "crosshair";
    });
    cv.addEventListener("pointerleave", function () {
      S[hoverKey] = null;
      markDirty();
    });
    cv.addEventListener("dblclick", function () {
      view.end = null;
      view.count = 140;
      markDirty();
    });
    cv.style.cursor = "crosshair";
  }

  function paintCrosshair(cv, h, key) {
    var geom = key === "hover" ? spotGeom : optGeom;
    var box = key === "hover" ? $("#spotOHLCBox") : $("#optOHLCBox");
    if (!geom || !box) return;
    var bars = key === "hover" ? S.bars : optBars();
    if (h.x < 6 || h.x > 6 + geom.plotW) { box.style.display = "none"; return; }
    var idx = Math.floor((h.x - 6) / geom.step) + geom.start;
    if (idx < geom.start || idx > geom.end || !bars[idx]) { box.style.display = "none"; return; }
    var b = bars[idx];
    box.style.display = "block";
    box.innerHTML = "<b>" + hhmm(b.t) + "</b> O " + num(b.o, 2) + " H " + num(b.h, 2) +
      " L " + num(b.l, 2) + " C " + num(b.c, 2) + " V " + num(b.v, 0);
  }

  function bindUI() {
    $("#syms").addEventListener("click", function (e) {
      var b = e.target.closest("button[data-sym]");
      if (!b) return;
      var sym = b.getAttribute("data-sym");
      if (sym === S.symbol) return;
      S.symbol = sym;
      S.gen++;
      stopLoaders();
      S.tape = S.tv = S.popup = S.audit = S.intel = null;
      S.optionTape = null; S.dte = null;
      S.desk = null; S.invOpen = null;
      S.live = null; S.bars = []; S.overlays = {}; S.forecast = null;
      S.spotView.end = null; S.optView.end = null; S.lastSpot = 0; S.lastOpt = 0;
      S.rateSamples = [];
      optLiveBars = [];
      $$("#syms button").forEach(function (x) { x.setAttribute("aria-selected", x === b ? "true" : "false"); });
      txt("spotSym", sym);
      txt("optSym", "\u2014");
      markDirty();
      openStream();
      startLoaders();
    });

    $("#tfTabs").addEventListener("click", function (e) {
      var b = e.target.closest("button[data-tf]");
      if (!b) return;
      var tf = b.getAttribute("data-tf");
      if (tf === S.tf) return;
      S.tf = tf;
      S.gen++;
      stopLoaders();
      S.bars = []; S.spotView.end = null;
      $$("#tfTabs button").forEach(function (x) { x.setAttribute("aria-selected", x === b ? "true" : "false"); });
      txt("spotTag", tf + " LIVE");
      startLoaders();
      markDirty();
    });

    [["#ovVwap", "vwap"], ["#ovEma", "ema"], ["#ovProfile", "profile"],
     ["#ovLevels", "levels"], ["#ovPlan", "plan"], ["#ovForecast", "forecast"]].forEach(function (pair) {
      var el = $(pair[0]);
      if (!el) return;
      el.addEventListener("click", function () {
        S.flags[pair[1]] = !S.flags[pair[1]];
        el.setAttribute("aria-pressed", S.flags[pair[1]] ? "true" : "false");
        markDirty();
      });
    });

    $("#zoomIn").addEventListener("click", function () { S.spotView.count = Math.max(24, S.spotView.count - 20); markDirty(); });
    $("#zoomOut").addEventListener("click", function () { S.spotView.count = Math.min(320, S.spotView.count + 20); markDirty(); });
    $("#zoomFit").addEventListener("click", function () {
      S.spotView.count = 140; S.spotView.end = null; S.optView.count = 80; S.optView.end = null; markDirty();
    });

    bindChart($("#spotChart"), S.spotView, "hover", function () { return S.bars.length; });
    bindChart($("#optChart"), S.optView, "hoverOpt", function () { return optBars().length; });

    var themeBtn = $("#themeBtn");
    if (themeBtn) themeBtn.addEventListener("click", function () {
      var light = document.documentElement.dataset.theme === "light";
      document.documentElement.dataset.theme = light ? "dark" : "light";
      S.theme = light ? "dark" : "light";
      themeBtn.textContent = light ? "LIGHT" : "DARK";
      themeBtn.setAttribute("aria-pressed", light ? "false" : "true");
      try { localStorage.setItem("kronos.theme", S.theme); } catch (e) {}
      markDirty();
    });

    var filter = $("#deskFilter");
    if (filter) filter.addEventListener("click", function (e) {
      var b = e.target.closest("button[data-v]");
      if (!b) return;
      S.deskFilter = b.getAttribute("data-v");
      $$("#deskFilter button").forEach(function (x) { x.setAttribute("aria-pressed", x === b ? "true" : "false"); });
      paintDesk();
      J("/api/kronos/desk?symbol=" + S.symbol + "&tf=" + S.tf + "&side=" + S.deskFilter)
        .then(function (d) { S.desk = d; paintDesk(); markDirty(); });
    });

    var mpick = $("#modelPick");
    if (mpick) mpick.addEventListener("click", function (e) {
      var b = e.target.closest("button[data-role]");
      if (!b) return;
      var key = b.getAttribute("data-role");
      if (S.modelPick[key]) delete S.modelPick[key]; else S.modelPick[key] = true;
      S.modelApplied = false; S.modelShowDetail = false;
      try { localStorage.setItem("kronos.modelPick", JSON.stringify(S.modelPick)); } catch (err) {}
      safe(paintModels)();
    });
    var modelDone = $("#modelDone");
    if (modelDone) modelDone.addEventListener("click", function () {
      S.modelApplied = true; S.modelShowDetail = false; safe(paintModels)();
    });
    var modelShow = $("#modelShow");
    if (modelShow) modelShow.addEventListener("click", function () {
      S.modelShowDetail = !S.modelShowDetail; safe(paintModels)();
    });

    var expand = $("#spotExpand");
    if (expand) expand.addEventListener("click", function () {
      var card = $("#spotCard");
      if (!card) return;
      var on = card.classList.toggle("expanded");
      expand.setAttribute("aria-pressed", on ? "true" : "false");
      expand.textContent = on ? "\u2715 CLOSE" : "\u26f6 FULL";
      markDirty();
    });
    document.addEventListener("keydown", function (e) {
      if (e.key !== "Escape") return;
      var card = $("#spotCard");
      if (card && card.classList.contains("expanded")) {
        card.classList.remove("expanded");
        if (expand) { expand.setAttribute("aria-pressed", "false"); expand.textContent = "\u26f6 FULL"; }
        markDirty();
      }
    });

    var invBtn = $("#invoiceBtn");
    if (invBtn) invBtn.addEventListener("click", function () { openInvoice(deskTrade()); });

    var dtrades = $("#deskTrades");
    if (dtrades) dtrades.addEventListener("click", function (e) {
      var row = e.target.closest("[data-inv]");
      if (!row) return;
      var no = row.getAttribute("data-inv");
      var list = (S.desk || {}).trades || [];
      var hit = null;
      for (var i = 0; i < list.length; i++) if (list[i].invoice_no === no) hit = list[i];
      if (hit) openInvoice(hit);
    });

    var modal = $("#invModal");
    if (modal) modal.addEventListener("click", function (e) { if (e.target === modal) closeInvoice(); });
    document.addEventListener("keydown", function (e) { if (e.key === "Escape") closeInvoice(); });
  }

  /* ------------------------------------------------------------------ */
  /* boot                                                                */
  /* ------------------------------------------------------------------ */
  function boot() {
    /* The render loop starts first: a broken panel must never stop the charts. */
    requestAnimationFrame(frame);
    S.theme = document.documentElement.dataset.theme === "light" ? "light" : "dark";
    try { S.modelPick = JSON.parse(localStorage.getItem("kronos.modelPick") || "{}") || {}; }
    catch (e) { S.modelPick = {}; }
    var tb = $("#themeBtn");
    if (tb) { tb.textContent = S.theme === "light" ? "DARK" : "LIGHT"; tb.setAttribute("aria-pressed", S.theme === "light" ? "true" : "false"); }
    safe(bindUI)();
    safe(openStream)();
    safe(startLoaders)();
    setInterval(function () { txt("clock", istClock()); }, 1000);
    txt("clock", istClock());
    window.addEventListener("resize", markDirty);

    /* read-only seam for automated proof */
    window.__kronos = function () {
      return {
        symbol: S.symbol, tf: S.tf, bars: S.bars.length,
        optBars: optBars().length, live: !!S.live,
        tickSeq: (S.live || {}).tick_seq || 0,
        spot: S.lastSpot, opt: S.lastOpt,
        forecast: (S.forecast || {}).available, fcCandles: ((S.forecast || {}).forecast_12_candles || []).length,
        models: ((S.audit || {}).models || []).length,
        modelsLoaded: ((S.audit || {}).models || []).filter(function (m) { return m.model_loaded; }).length,
        state: (S.state || {}).state, score: (S.state || {}).score,
        errors: S.errors, rtt: S.rtt, frames: frames, draws: draws,
        indChips: (($("#indStrip") || {}).children || {}).length || 0,
        deskState: ((S.desk || {}).confirmation || {}).state || null,
        deskSide: ((S.desk || {}).confirmation || {}).side || null,
        deskGrade: ((S.desk || {}).confirmation || {}).grade || null,
        deskPlan: !!(S.desk || {}).plan && !!(S.desk || {}).plan.available,
        deskTrades: (((S.desk || {}).trades) || []).length,
        deskPercent: ((S.desk || {}).confirmation || {}).percent || null,
        deskComponents: (((S.desk || {}).confirmation || {}).components || []).length,
        deskTrigger: ((S.desk || {}).trigger || {}).state || null,
        deskTriggerFired: !!((S.desk || {}).trigger || {}).fired,
        deskLatency: ((S.desk || {}).trigger || {}).latency_ms || null,
        deskHold: (((S.desk || {}).confirmation || {}).halftrend || {}).hold || null,
        modelApplied: S.modelApplied,
        modelPicked: Object.keys(S.modelPick || {}).length,
        chartExpanded: !!(document.getElementById("spotCard") && document.getElementById("spotCard").classList.contains("expanded")),
        theme: S.theme
      };
    };
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
