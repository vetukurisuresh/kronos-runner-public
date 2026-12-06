/* KRONOS PRO V6 — enterprise cockpit engine.
   Data path: /api/kronos/live-stream (SSE) + /api/fast-tick fallback,
   /api/kronos/tape, /api/kronos/tv, /api/kronos/desk, /api/chart-intelligence,
   /api/trade/mode (risk rails), /api/ledger, /api/model-audit.

   Chart rules (mirrored by dashboard/chart_layout.py):
   * the Y-domain comes from the VISIBLE candles + 6 % padding only;
   * right-axis badges are placed with a hard 22 px gap, max 6, LTP first. */
(function () {
  "use strict";

  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };

  var PAD_RATIO = 0.06;
  var TAG_GAP = 22;
  var MAX_TAGS = 6;

  var S = {
    symbol: "NIFTY", tf: "5m", gen: 0,
    tape: null, tv: null, audit: null, ledger: null, mode: null, intel: null,
    bars: [], overlays: {}, forecast: null, popup: null, state: null, pack: {},
    live: null, liveAt: 0, rateSamples: [], rtt: 0, sseLatency: 0,
    spotView: { count: 150, end: null },
    optView: { count: 90, end: null },
    flags: { tbu: true, ht: true, profile: true, ob: true, vwap: true, ema: true,
             forecast: true, plan: true, rsi: false },
    optionTape: null, dte: null,
    hover: null, hoverOpt: null, streamOk: false, errors: 0,
    lastSpot: 0, lastOpt: 0,
    desk: null, theme: null, invOpen: null,
    modelPick: {}, modelApplied: false,
    indSettings: null, indOpen: false, diagOpen: false,
    optPinned: false, optAutoAt: 0, optDragged: false,
    spotGeom: null, optGeom: null, axisTags: { spot: [], opt: [] }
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
  function dayFull(t) {
    if (!t) return "";
    var d = new Date(Number(t) * 1000 + 19800000);
    var wd = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"][d.getUTCDay()];
    var mon = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"][d.getUTCMonth()];
    var iso = d.toISOString();
    return wd + " " + iso.slice(8, 10) + " " + mon;
  }
  function txt(id, v) { var e = document.getElementById(id); if (e) e.textContent = v; }
  function html(id, v) { var e = document.getElementById(id); if (e) e.innerHTML = v; }
  function cls(id, v) { var e = document.getElementById(id); if (e) e.className = v; }
  function safe(fn) {
    return function () {
      try { return fn.apply(null, arguments); }
      catch (e) { S.errors++; if (window.console) console.warn(e); }
    };
  }

  /* ------------------------------------------------------------------ */
  /* transport                                                           */
  /* ------------------------------------------------------------------ */
  function J(url) {
    var t0 = performance.now();
    return fetch(url, { cache: "no-store" }).then(function (r) {
      if (!r.ok) throw new Error(url + " " + r.status);
      return r.json().then(function (j) {
        if (url.indexOf("ping") >= 0 || url.indexOf("fast-tick") >= 0) S.rtt = performance.now() - t0;
        return j;
      });
    });
  }
  function POST(url, body) {
    return fetch(url, {
      method: "POST", cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {})
    }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, body: j }; }); });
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
  /* canvas                                                              */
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
    return { ctx: ctx, w: w, h: h, dpr: dpr };
  }

  var C = {
    up: "#12b981", up2: "#3ce3a4", down: "#f43f5e", down2: "#ff7288",
    grid: "rgba(255,255,255,.06)", axis: "#a7b8cc", text: "#dbe6f3",
    vwap: "#22d3ee", ema21: "#a78bfa", ema89: "#f5b544",
    profile: "rgba(34,211,238,.13)", poc: "rgba(245,181,68,.20)",
    last: "#e9eff8", fc: "#e6edf7", fcBand: "rgba(219,228,240,.08)",
    entry: "#4d8dff", sl: "#f43f5e", tsl: "#f5b544", t1: "#12b981", t2: "#3ce3a4"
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
  function shortVol(v) {
    if (!isFinite(v) || v <= 0) return "";
    if (v >= 1e6) return (v / 1e6).toFixed(2) + "M";
    if (v >= 1e3) return Math.round(v / 1e3) + "K";
    return String(Math.round(v));
  }

  /* ------------------------ axis maths (shared) ---------------------- */
  function visibleDomain(bars, start, end) {
    var lo = Infinity, hi = -Infinity, i, b, l, h;
    for (i = start; i <= end; i++) {
      b = bars[i];
      if (!b) continue;
      l = Number(b.l); h = Number(b.h);
      if (isFinite(l) && l < lo) lo = l;
      if (isFinite(h) && h > hi) hi = h;
    }
    if (!isFinite(lo) || !isFinite(hi)) return null;
    if (hi - lo < 1e-9) { hi += 1; lo -= 1; }
    var span = hi - lo;
    return [lo - span * PAD_RATIO, hi + span * PAD_RATIO];
  }

  /* Deterministic right-axis de-collision.  Mirrors chart_layout.layout_tags:
     priority first, then distance to the live price; keep at most six; then a
     forward pass with a hard 22 px gap and a backward clamp at the pane edge. */
  function layoutTags(items, top, bottom, anchorY) {
    var usable = (items || []).filter(function (it) {
      return it && isFinite(Number(it.y));
    }).map(function (it) {
      return { y: Number(it.y), priority: Number(it.priority) || 9, item: it };
    });
    if (!usable.length) return [];
    var anchor = anchorY === undefined || anchorY === null ? usable[0].y : Number(anchorY);
    usable.sort(function (a, b) {
      if (a.priority !== b.priority) return a.priority - b.priority;
      return Math.abs(a.y - anchor) - Math.abs(b.y - anchor);
    });
    var span = Math.max(0, bottom - top);
    var room = Math.floor(span / TAG_GAP) + 1;
    var limit = Math.max(1, Math.min(MAX_TAGS, room));
    while (limit >= 1) {
      var placed = placeTags(usable.slice(0, limit), top, bottom);
      if (placed) return placed;
      limit -= 1;
    }
    return [];
  }

  function placeTags(keep, top, bottom) {
    var rows = keep.map(function (r) { return { y: r.y, priority: r.priority, item: r.item, dy: r.y }; });
    rows.sort(function (a, b) { return a.y - b.y; });
    var i, n = rows.length;
    for (i = 0; i < n; i++) {
      rows[i].dy = i === 0 ? Math.max(rows[i].y, top)
                           : Math.max(rows[i].y, rows[i - 1].dy + TAG_GAP);
    }
    if (rows[n - 1].dy > bottom) {
      rows[n - 1].dy = bottom;
      for (i = n - 2; i >= 0; i--) rows[i].dy = Math.min(rows[i].dy, rows[i + 1].dy - TAG_GAP);
      if (rows[0].dy < top) return null;
    }
    for (i = 1; i < n; i++) {
      if (rows[i].dy - rows[i - 1].dy < TAG_GAP - 1e-6) return null;
    }
    return rows;
  }

  /* ------------------------------------------------------------------ */
  /* plot                                                                */
  /* ------------------------------------------------------------------ */
  function plot(cv, cfg) {
    var f = fit(cv), ctx = f.ctx, w = f.w, h = f.h;
    ctx.clearRect(0, 0, w, h);
    var bars = cfg.bars || [];
    if (!bars.length) return null;

    var axW = Math.max(96, Math.min(134, Math.round(w * 0.11)));
    var padT = 12;
    var timeB = 44;
    var volH = cfg.volume === false ? 0 : Math.max(22, Math.round(h * 0.15));
    var rsiH = cfg.rsiPoints ? Math.max(46, Math.round(h * 0.18)) : 0;
    var gapV = volH ? 8 : 0;
    var gapR = rsiH ? 8 : 0;
    var plotW = Math.max(20, w - axW - 10);
    var plotH = Math.max(40, h - padT - timeB - volH - gapV - rsiH - gapR);
    var total = bars.length;
    var count = Math.max(18, Math.min(cfg.count || 150, total));
    var end = cfg.end === null || cfg.end === undefined ? total - 1
              : Math.min(total - 1, Math.max(0, cfg.end));
    var start = Math.max(0, end - count + 1);
    var step = plotW / Math.max(1, count);
    var axisX = 8 + plotW;
    var x = function (i) { return 8 + (i - start + 0.5) * step; };

    /* visible candles only — a far level never stretches this domain */
    var dom = visibleDomain(bars, start, end);
    if (!dom) return null;
    var lo = dom[0], hi = dom[1];
    var y = function (p) { return padT + plotH - ((p - lo) / (hi - lo)) * plotH; };
    var dec = 2;

    /* ---------- grid + price ladder ---------- */
    ctx.fillStyle = "rgba(255,255,255,.02)";
    ctx.fillRect(axisX + 1, 0, axW - 4, padT + plotH + 2);
    ctx.font = "700 12px ui-monospace,Consolas,monospace";
    ctx.textAlign = "left"; ctx.textBaseline = "middle";
    var ticks = niceTicks(lo, hi, 6), i;
    for (i = 0; i < ticks.length; i++) {
      var yy = Math.round(y(ticks[i])) + 0.5;
      if (yy < padT - 1 || yy > padT + plotH + 1) continue;
      ctx.strokeStyle = C.grid; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(8, yy); ctx.lineTo(axisX, yy); ctx.stroke();
      ctx.fillStyle = "#e4ecf7";
      ctx.fillText(num(ticks[i], dec), axisX + 9, yy);
      ctx.fillStyle = "rgba(167,184,204,.55)";
      ctx.fillRect(axisX + 2, yy - 1, 4, 2);
    }
    ctx.strokeStyle = "rgba(167,184,204,.32)"; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(axisX + 0.5, 0); ctx.lineTo(axisX + 0.5, padT + plotH); ctx.stroke();

    /* ---------- flux order blocks (<=14 % alpha) ---------- */
    var zones = cfg.zones || [];
    for (i = 0; i < zones.length; i++) {
      var z = zones[i], zt = Number(z.top), zb = Number(z.bottom);
      if (!isFinite(zt) || !isFinite(zb)) continue;
      var zy1 = y(zt), zy2 = y(zb);
      if (zy2 < padT || zy1 > padT + plotH) continue;
      var top2 = Math.max(padT, Math.min(zy1, zy2));
      var bot2 = Math.min(padT + plotH, Math.max(zy1, zy2));
      ctx.fillStyle = z.kind === "bear" ? "rgba(244,63,94,.11)" : "rgba(18,185,129,.11)";
      ctx.fillRect(8, top2, plotW, Math.max(1, bot2 - top2));
      ctx.strokeStyle = z.kind === "bear" ? "rgba(244,63,94,.26)" : "rgba(18,185,129,.26)";
      ctx.setLineDash([3, 4]);
      ctx.strokeRect(8.5, top2 + 0.5, plotW, Math.max(1, bot2 - top2));
      ctx.setLineDash([]);
    }

    /* ---------- volume profile (<=14 % alpha) ---------- */
    var prof = cfg.profile || [];
    if (prof.length) {
      var vmax = 0;
      for (i = 0; i < prof.length; i++) vmax = Math.max(vmax, Number(prof[i].total_vol) || 0);
      var maxW = Math.min(64, plotW * 0.22);
      for (i = 0; i < prof.length; i++) {
        var pb = prof[i], py = y(Number(pb.price));
        if (py < padT || py > padT + plotH) continue;
        var bw = vmax > 0 ? (Number(pb.total_vol) / vmax) * maxW : 0;
        ctx.fillStyle = pb.is_poc ? C.poc : (pb.in_value_area ? C.profile : "rgba(139,157,180,.07)");
        var bh2 = Math.max(1, Math.min(plotH / Math.max(prof.length, 1) - 0.6, 8));
        ctx.fillRect(axisX - bw, py - bh2 / 2, bw, bh2);
      }
    }

    /* ---------- candles ---------- */
    var bodyW = Math.max(1.2, Math.min(step * 0.68, 17));
    ctx.save();
    ctx.beginPath(); ctx.rect(6, padT, plotW + 4, plotH); ctx.clip();
    for (i = start; i <= end; i++) {
      var b = bars[i]; if (!b) continue;
      var o = Number(b.o), cq = Number(b.c), hh = Number(b.h), ll = Number(b.l);
      var col = cq >= o ? C.up : C.down;
      var cx = x(i);
      ctx.strokeStyle = col; ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(cx) + 0.5, y(hh));
      ctx.lineTo(Math.round(cx) + 0.5, y(ll));
      ctx.stroke();
      var y1 = y(Math.max(o, cq)), y2 = y(Math.min(o, cq));
      ctx.fillStyle = col;
      ctx.fillRect(cx - bodyW / 2, y1, bodyW, Math.max(1, y2 - y1));
    }
    ctx.restore();

    /* ---------- indicator lines (clipped, never in the domain) -------- */
    var steps = cfg.steps || [];
    ctx.save();
    ctx.beginPath(); ctx.rect(6, padT, plotW + 4, plotH); ctx.clip();
    for (i = 0; i < steps.length; i++) {
      var sr = steps[i];
      var pts = sr.points || [];
      if (!pts.length) continue;
      ctx.strokeStyle = sr.color; ctx.lineWidth = sr.width || 1.3;
      ctx.setLineDash(sr.dash && sr.dash.length ? sr.dash : []);
      ctx.beginPath();
      var drew = false;
      for (var k = 0; k < pts.length; k++) {
        var pt = pts[k];
        if (!pt || pt.length < 2) continue;
        var idx = cfg.tIndex ? cfg.tIndex[pt[0]] : k;
        if (idx === undefined || idx === null || idx < start || idx > end) continue;
        var vv = Number(pt[1]);
        if (!isFinite(vv)) continue;
        var px = x(idx), pyy = y(vv);
        if (!drew) { ctx.moveTo(px, pyy); drew = true; } else ctx.lineTo(px, pyy);
      }
      if (drew) ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();

    /* ---------- levels in range + trade markers ---------- */
    var allLines = cfg.lines || [];
    var inRange = [], far = [], L, lv;
    for (i = 0; i < allLines.length; i++) {
      L = allLines[i]; lv = Number(L.price);
      if (!isFinite(lv) || lv <= 0) continue;
      var ly = y(lv);
      if (ly >= padT && ly <= padT + plotH) { inRange.push({ line: L, y: ly }); }
      else far.push({ line: L, y: Math.max(padT, Math.min(padT + plotH, ly)) });
    }
    ctx.save();
    ctx.beginPath(); ctx.rect(6, padT, plotW + 4, plotH); ctx.clip();
    for (i = 0; i < inRange.length; i++) {
      L = inRange[i].line;
      ctx.save();
      ctx.strokeStyle = L.color || "rgba(139,157,180,.6)";
      ctx.setLineDash(L.dash && L.dash.length ? L.dash : [3, 3]);
      ctx.lineWidth = L.width || 1;
      ctx.beginPath(); ctx.moveTo(8, inRange[i].y); ctx.lineTo(axisX, inRange[i].y); ctx.stroke();
      ctx.restore();
    }
    for (i = 0; i < far.length; i++) {
      L = far[i].line;
      ctx.save();
      ctx.strokeStyle = L.color || "rgba(139,157,180,.45)";
      ctx.setLineDash([1, 5]); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(8, far[i].y); ctx.lineTo(axisX, far[i].y); ctx.stroke();
      ctx.restore();
    }
    var marks = cfg.markers || [];
    for (i = 0; i < marks.length; i++) {
      var M = marks[i];
      var midx = cfg.tIndex ? cfg.tIndex[M.t] : null;
      if (midx === undefined || midx === null || midx < start || midx > end) continue;
      var mx = x(midx), my = y(Number(M.price));
      ctx.save();
      ctx.strokeStyle = M.color || C.entry;
      ctx.setLineDash([2, 4]); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(mx, padT); ctx.lineTo(mx, padT + plotH); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = M.color || C.entry;
      ctx.beginPath();
      if (M.side === "CE") { ctx.moveTo(mx, my + 2); ctx.lineTo(mx - 5, my + 11); ctx.lineTo(mx + 5, my + 11); }
      else if (M.side === "PE") { ctx.moveTo(mx, my - 2); ctx.lineTo(mx - 5, my - 11); ctx.lineTo(mx + 5, my - 11); }
      else ctx.arc(mx, my, 3.5, 0, 6.2832);
      ctx.closePath(); ctx.fill();
      ctx.restore();
    }
    ctx.restore();

    /* ---------- 12 hollow forecast candles right of NOW --------------- */
    var fcEnd = end;
    var fcCount = 0;
    var fcs = (cfg.forecast && cfg.forecast.length) ? cfg.forecast : null;
    if (fcs && fcs.length) {
      var fw = Math.max(1.2, Math.min(step * 0.66, 15));
      var fx0 = axisX - step * 0.2;
      var shrink = (fx0 + step * fcs.length) > axisX ? (axisX - fx0) / (step * fcs.length) : 1;
      if (shrink < 0.25) { fcs = fcs.slice(0, 4); shrink = (axisX - fx0) / Math.max(step * fcs.length, 1); }
      var fcStep = step * Math.max(0.25, Math.min(1, shrink));
      for (i = 0; i < fcs.length; i++) {
        var fb = fcs[i], fxx = fx0 + i * fcStep;
        if (fxx > axisX - 2) break;
        var fo = y(Number(fb.o)), fcl = y(Number(fb.c)),
            fhi = y(Number(fb.h)), flo = y(Number(fb.l));
        ctx.strokeStyle = C.fc; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(fxx, fhi); ctx.lineTo(fxx, flo); ctx.stroke();
        ctx.strokeRect(fxx - fw / 2 * 0.8, Math.min(fo, fcl), fw * 0.8,
                       Math.max(1.5, Math.abs(fcl - fo)));
        fcCount++;
      }
      fcEnd = end + fcCount;
      if (fcCount) {
        ctx.fillStyle = "rgba(219,228,240,.45)";
        ctx.font = "700 10px ui-monospace,Consolas,monospace";
        ctx.textAlign = "left"; ctx.textBaseline = "top";
        ctx.fillText("FC", fx0 - 6, padT + 2);
      }
    }

    /* ---------- last price line ---------- */
    var lastBar = bars[end];
    var lastP = Number(lastBar.c);
    var lastUp = Number(lastBar.c) >= Number(lastBar.o);
    if (isFinite(lastP)) {
      ctx.strokeStyle = lastUp ? C.up2 : C.down2;
      ctx.setLineDash([2, 3]); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(8, y(lastP)); ctx.lineTo(axisX + 1, y(lastP)); ctx.stroke();
      ctx.setLineDash([]);
    }

    /* ---------- right-axis tags, de-collided ---------- */
    var tagsIn = [];
    if (isFinite(lastP)) {
      tagsIn.push({ y: y(lastP), text: "LTP " + num(lastP, dec), priority: 1,
                    solid: lastUp ? C.up : C.down, fg: "#04121a", bold: true });
    }
    for (i = 0; i < inRange.length; i++) {
      L = inRange[i].line;
      if (!L.label) continue;
      tagsIn.push({ y: inRange[i].y, text: L.label + " " + num(Number(L.price), dec),
                    priority: L.priority || 3, solid: null, fg: L.color || C.axis });
    }
    for (i = 0; i < far.length; i++) {
      L = far[i].line;
      if (!L.label) continue;
      tagsIn.push({ y: far[i].y, text: L.label + " " + num(Number(L.price), dec),
                    priority: (L.priority || 3) + 1, solid: null, fg: L.color || C.axis,
                    edge: Number(L.price) > hi ? "top" : "bottom" });
    }
    var placedTags = layoutTags(tagsIn, padT + 8, padT + plotH - 8, isFinite(lastP) ? y(lastP) : null);

    ctx.save();
    ctx.beginPath(); ctx.rect(axisX + 1, 0, axW, padT + plotH + 2); ctx.clip();
    for (i = 0; i < placedTags.length; i++) {
      var T = placedTags[i].item, ty = placedTags[i].dy;
      var tagH = T.bold ? 19 : 17;
      ctx.fillStyle = T.solid || "rgba(9,15,23,.95)";
      ctx.fillRect(axisX + 3, ty - tagH / 2, axW - 8, tagH);
      if (!T.solid) {
        ctx.strokeStyle = "rgba(167,184,204,.26)"; ctx.lineWidth = 1;
        ctx.strokeRect(axisX + 3.5, ty - tagH / 2 + 0.5, axW - 9, tagH - 1);
      }
      ctx.fillStyle = T.fg;
      ctx.font = (T.bold ? "800 12px " : "700 11px ") + "ui-monospace,Consolas,monospace";
      ctx.textAlign = "left"; ctx.textBaseline = "middle";
      ctx.fillText(T.text.length > 17 ? T.text.slice(0, 17) : T.text, axisX + 7, ty);
    }
    ctx.restore();

    /* ---------- volume pane ---------- */
    if (volH > 0) {
      var vy0 = padT + plotH + gapV, vh2 = Math.max(6, volH - 4), vmaxAll = 0;
      for (i = start; i <= end; i++) vmaxAll = Math.max(vmaxAll, Number(bars[i].v) || 0);
      ctx.strokeStyle = "rgba(167,184,204,.18)";
      ctx.beginPath(); ctx.moveTo(8, vy0 - 3.5); ctx.lineTo(axisX, vy0 - 3.5); ctx.stroke();
      for (i = start; i <= end; i++) {
        var vb = bars[i], vv2 = Number(vb.v) || 0;
        var vh3 = vmaxAll > 0 ? (vv2 / vmaxAll) * vh2 : 0;
        var vup = Number(vb.c) >= Number(vb.o);
        ctx.fillStyle = vup ? "rgba(18,185,129,.42)" : "rgba(244,63,94,.42)";
        var bwid = Math.max(1, Math.min(step * 0.66, 12));
        ctx.fillRect(x(i) - bwid / 2, vy0 + vh2 - vh3, bwid, vh3);
      }
      if (vmaxAll > 0) {
        ctx.font = "700 10px ui-monospace,Consolas,monospace";
        ctx.fillStyle = "rgba(167,184,204,.85)";
        ctx.textAlign = "left"; ctx.textBaseline = "top";
        ctx.fillText(shortVol(vmaxAll), axisX + 9, vy0 + 1);
      }
    }

    /* ---------- optional Ultimate RSI pane ---------- */
    if (rsiH > 0) {
      var ry0 = padT + plotH + gapV + volH + gapR;
      var rh = Math.max(20, rsiH - 4);
      var ry = function (v) { return ry0 + rh - (Math.max(0, Math.min(100, v)) / 100) * rh; };
      ctx.strokeStyle = "rgba(167,184,204,.18)";
      ctx.beginPath(); ctx.moveTo(8, ry0 - 2.5); ctx.lineTo(axisX, ry0 - 2.5); ctx.stroke();
      [38, 50, 62].forEach(function (lvl) {
        ctx.strokeStyle = lvl === 50 ? "rgba(167,184,204,.22)" : "rgba(167,184,204,.12)";
        ctx.setLineDash(lvl === 50 ? [] : [3, 4]);
        ctx.beginPath(); ctx.moveTo(8, ry(lvl)); ctx.lineTo(axisX, ry(lvl)); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = "rgba(167,184,204,.6)";
        ctx.font = "700 9.5px ui-monospace,Consolas,monospace";
        ctx.textAlign = "left"; ctx.textBaseline = "middle";
        ctx.fillText(String(lvl), axisX + 9, ry(lvl));
      });
      var rp = cfg.rsiPoints || [];
      ctx.strokeStyle = "#22d3ee"; ctx.lineWidth = 1.4;
      ctx.beginPath();
      var rdrew = false;
      for (i = 0; i < rp.length; i++) {
        var rpt = rp[i];
        if (!rpt || rpt.length < 2) continue;
        var ridx = cfg.tIndex ? cfg.tIndex[rpt[0]] : i;
        if (ridx === undefined || ridx === null || ridx < start || ridx > end) continue;
        var rv = Number(rpt[1]);
        if (!isFinite(rv)) continue;
        if (!rdrew) { ctx.moveTo(x(ridx), ry(rv)); rdrew = true; } else ctx.lineTo(x(ridx), ry(rv));
      }
      if (rdrew) ctx.stroke();
      ctx.fillStyle = "rgba(34,211,238,.85)";
      ctx.font = "700 10px ui-monospace,Consolas,monospace";
      ctx.textAlign = "left"; ctx.textBaseline = "top";
      ctx.fillText("ULTIMATE RSI", 12, ry0 + 2);
    }

    /* ---------- two-row time axis ---------- */
    var baseY = padT + plotH + (volH ? gapV + volH : 0) + (rsiH ? gapR + rsiH : 0) + 6;
    var per = Math.max(1, Math.round(plotW / 96));
    var lastKey = null, dayRow = [];
    for (i = start; i <= end; i++) {
      var sT = Number(bars[i].t) || 0, dK = istDay(sT);
      var newDay = lastKey === null || dK !== lastKey;
      lastKey = dK;
      if (!newDay) continue;
      dayRow.push(i);
      if (i > start) {
        ctx.save();
        ctx.strokeStyle = "rgba(167,184,204,.14)";
        ctx.setLineDash([3, 5]); ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x(i) - step / 2, padT); ctx.lineTo(x(i) - step / 2, baseY + 24);
        ctx.stroke(); ctx.restore();
      }
    }
    var lastDate = -1e8, dateSpans = [], dj;
    for (dj = 0; dj < dayRow.length; dj++) {
      var dT = Number(bars[dayRow[dj]].t) || 0;
      var full = dayFull(dT);
      ctx.font = "700 10px ui-monospace,Consolas,monospace";
      var dw = ctx.measureText(full).width;
      var dx = Math.min(Math.max(x(dayRow[dj]), 10 + dw / 2), axisX - dw / 2 - 4);
      if (dx - dw / 2 < lastDate + 10) continue;
      ctx.fillStyle = "#93a6bc"; ctx.textAlign = "center"; ctx.textBaseline = "top";
      ctx.fillText(full, dx, baseY + 17);
      lastDate = dx + dw / 2;
      dateSpans.push([dx - dw / 2 - 4, dx + dw / 2 + 4]);
    }
    var lastRight = -1e8, dPtr = 0;
    for (i = start; i <= end; i++) {
      var isOpen = dPtr < dayRow.length && dayRow[dPtr] === i;
      if (isOpen) dPtr++;
      if (!isOpen && (i - start) % per !== 0) continue;
      var cT = Number(bars[i].t) || 0;
      var hhT = hhmm(cT);
      ctx.font = isOpen ? "800 12px ui-monospace,Consolas,monospace" : "700 11.5px ui-monospace,Consolas,monospace";
      var tw = ctx.measureText(hhT).width;
      var lx = Math.max(x(i), tw / 2 + 8);
      var hitDate = false;
      for (dj = 0; dj < dateSpans.length; dj++) {
        if (lx + tw / 2 > dateSpans[dj][0] && lx - tw / 2 < dateSpans[dj][1]) { hitDate = true; break; }
      }
      if (hitDate && !isOpen) continue;
      if (lx - tw / 2 < lastRight + 14) continue;
      if (lx + tw / 2 > axisX - 4) continue;
      ctx.fillStyle = isOpen ? "#eef3fa" : "#a7b8cc";
      ctx.textAlign = "center"; ctx.textBaseline = "top";
      ctx.fillText(hhT, lx, baseY);
      lastRight = lx + tw / 2;
    }

    /* ---------- crosshair ---------- */
    var hover = cfg.hover;
    if (hover && hover.x > 8 && hover.x < axisX) {
      var hvIdx = Math.floor((hover.x - 8) / step) + start;
      if (hvIdx >= start && hvIdx <= end) {
        var hx = x(hvIdx);
        ctx.save();
        ctx.strokeStyle = "rgba(234,241,250,.32)";
        ctx.setLineDash([2, 3]); ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(hx, padT); ctx.lineTo(hx, baseY - 4); ctx.stroke();
        if (hover.y > padT && hover.y < padT + plotH) {
          ctx.beginPath(); ctx.moveTo(8, hover.y); ctx.lineTo(axisX, hover.y); ctx.stroke();
        }
        ctx.setLineDash([]);
        if (hover.y > padT && hover.y < padT + plotH) {
          var hvPrice = lo + (padT + plotH - hover.y) / plotH * (hi - lo);
          ctx.fillStyle = "rgba(9,15,23,.97)";
          ctx.fillRect(axisX + 3, hover.y - 9, axW - 8, 18);
          ctx.fillStyle = "#eef3fa";
          ctx.font = "700 11.5px ui-monospace,Consolas,monospace";
          ctx.textAlign = "left"; ctx.textBaseline = "middle";
          ctx.fillText(num(hvPrice, dec), axisX + 7, hover.y);
        }
        var htTxt = dayFull(bars[hvIdx].t) + "  " + hhmm(bars[hvIdx].t);
        ctx.font = "700 11.5px ui-monospace,Consolas,monospace";
        var htw = ctx.measureText(htTxt).width + 16;
        var htx = Math.max(8, Math.min(hx - htw / 2, axisX - htw));
        ctx.fillStyle = "rgba(9,15,23,.97)";
        ctx.fillRect(htx, baseY - 4, htw, 30);
        ctx.fillStyle = "#eef3fa";
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText(htTxt, htx + htw / 2, baseY + 6);
        ctx.restore();
      }
    }

    return {
      start: start, end: end, count: count, step: step, plotW: plotW, plotH: plotH,
      padT: padT, x: x, y: y, lo: lo, hi: hi, total: total, fcEnd: fcEnd,
      axisX: axisX, tags: placedTags.map(function (t) {
        return { text: t.item.text, y: Math.round(t.y * 100) / 100,
                 dy: Math.round(t.dy * 100) / 100, priority: t.item.priority };
      }),
      hiddenTags: Math.max(0, tagsIn.length - placedTags.length)
    };
  }

  /* ------------------------------------------------------------------ */
  /* indicators                                                          */
  /* ------------------------------------------------------------------ */
  function tvParts() {
    var d = S.tv || {};
    return d.tv || {};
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
      out.push({ points: tbu.or_close, color: "rgba(56,110,255,.85)", width: 1.4 });
      out.push({ points: tbu.tgt_high, color: "rgba(242,54,69,.72)", width: 1.1, dash: [4, 3] });
      out.push({ points: tbu.tgt_low, color: "rgba(8,153,129,.78)", width: 1.1, dash: [4, 3] });
    }
    var ht = tv.half_trend || {};
    if (S.flags.ht && ht.available && ht.ht_line && ht.ht_line.length) {
      out.push({ points: ht.ht_line, width: 1.7,
                 color: ht.trend === "BULL" ? "rgba(18,185,129,.92)" : "rgba(244,63,94,.92)" });
    }
    if (S.flags.vwap && S.overlays && S.overlays.vwap) {
      out.push({ points: (S.overlays.vwap || {}).points, color: "rgba(34,211,238,.9)", width: 1.3 });
    }
    if (S.flags.ema && S.overlays && S.overlays.ema21) {
      out.push({ points: S.overlays.ema21, color: "rgba(167,139,250,.85)", width: 1.1 });
      out.push({ points: S.overlays.ema89, color: "rgba(245,181,68,.7)", width: 1.1 });
    }
    return out;
  }
  function tvLevels() {
    var out = [], tv = tvParts();
    var tbu = tv.tbu || {}, ht = tv.half_trend || {}, vp = tv.volume_profile || {};
    var close = Number(S.lastSpot) || (S.bars.length ? Number(S.bars[S.bars.length - 1].c) : 0);
    if (S.flags.tbu && tbu.available) {
      if (tbu.or_close) out.push({ price: tbu.or_close, label: "TBU OR", color: "rgba(77,141,255,.85)", priority: 3 });
      if (tbu.tgt_high) out.push({ price: tbu.tgt_high, label: "TBU HI", color: "rgba(255,114,136,.7)", priority: 4 });
      if (tbu.tgt_low) out.push({ price: tbu.tgt_low, label: "TBU LO", color: "rgba(60,227,164,.7)", priority: 4 });
    }
    var htLine = lastVal(ht.ht_line);
    if (S.flags.ht && htLine) out.push({ price: htLine, label: "HT", color: ht.trend === "BULL" ? "rgba(18,185,129,.85)" : "rgba(244,63,94,.85)", priority: 3 });
    if (S.flags.profile && vp.available) {
      if (vp.poc) out.push({ price: vp.poc, label: "POC", color: "rgba(245,181,68,.85)", priority: 3 });
      if (vp.vah) out.push({ price: vp.vah, label: "VAH", color: "rgba(34,211,238,.55)", priority: 4 });
      if (vp.val) out.push({ price: vp.val, label: "VAL", color: "rgba(34,211,238,.55)", priority: 4 });
    }
    var ob = tv.order_blocks || {};
    if (S.flags.ob && ob.available) {
      (ob.zones || []).slice(-2).forEach(function (z, idx) {
        var mid = Number(z.mid) || ((Number(z.top) + Number(z.bottom)) / 2);
        if (isFinite(mid) && mid > 0) {
          out.push({ price: mid, label: "OB" + (z.kind === "bear" ? "↓" : "↑"),
                     color: z.kind === "bear" ? "rgba(244,63,94,.6)" : "rgba(18,185,129,.6)",
                     priority: 4 });
        }
      });
    }
    return out;
  }

  /* map price -> priority for the tag engine */
  function planLines(opts) {
    var out = { lines: [], markers: [], zones: [] };
    var t = deskTrade();
    var d = S.desk || {};
    var plan = (t && t.plan && t.plan.available) ? t.plan : (d.plan || {});
    if (S.flags.plan && plan && plan.available) {
      if (plan.entry_index) out.lines.push({ price: Number(plan.entry_index), label: "ENTRY", color: C.entry, priority: 2, dash: [] });
      if (plan.stop_index) out.lines.push({ price: Number(plan.stop_index), label: "SL", color: C.sl, priority: 2, dash: [4, 3] });
      if (plan.t1_index) out.lines.push({ price: Number(plan.t1_index), label: "T1", color: C.t1, priority: 3, dash: [2, 4] });
      if (plan.t2_index) out.lines.push({ price: Number(plan.t2_index), label: "T2", color: C.t2, priority: 4, dash: [2, 4] });
      if (t && t.tsl_index) out.lines.push({ price: Number(t.tsl_index), label: "TSL", color: C.tsl, priority: 2, dash: [1, 4] });
    }
    if (!opts || !opts.noMarkers) {
      if (t && t.entry_ts) {
        out.markers.push({ t: t.entry_ts, price: Number(t.entry_index), side: t.side,
                           label: (t.side || "") + " ENTRY", color: t.side === "CE" ? "#12b981" : "#f43f5e" });
      }
      if (t && t.exit_ts) {
        out.markers.push({ t: t.exit_ts, price: Number(t.exit_index), side: "EXIT",
                           label: "EXIT", color: "#f5b544" });
      }
    }
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* spot chart                                                          */
  /* ------------------------------------------------------------------ */
  function tIndex() {
    var map = {};
    for (var i = 0; i < S.bars.length; i++) map[S.bars[i].t] = i;
    return map;
  }

  function forecastCandles() {
    var f = (S.tv && S.tv.cone) || S.forecast || {};
    var list = f.forecast_12_candles || [];
    /* The persisted cone emits {time, open, high, low, close}; a NEURAL pass
       emits the same dict shape, and older caches may hold [t,o,h,l,c]. */
    return list.map(function (c) {
      if (Array.isArray(c)) {
        return { o: Number(c[1]), h: Number(c[2]), l: Number(c[3]), c: Number(c[4]) };
      }
      var o = c.o !== undefined ? c.o : c.open;
      var h = c.h !== undefined ? c.h : c.high;
      var l = c.l !== undefined ? c.l : c.low;
      var cl = c.c !== undefined ? c.c : c.close;
      return { o: Number(o), h: Number(h), l: Number(l), c: Number(cl) };
    }).filter(function (c) {
      return isFinite(c.o) && isFinite(c.c) && isFinite(c.h) && isFinite(c.l);
    }).slice(0, 12);
  }

  function paintIndicators() {
    var el = $("#indStrip");
    if (!el) return;
    var tv = tvParts();
    var tbu = tv.tbu || {}, ht = tv.half_trend || {}, vp = tv.volume_profile || {};
    var close = Number(S.lastSpot) || (S.bars.length ? Number(S.bars[S.bars.length - 1].c) : 0);
    var orC = lastVal(tbu.or_close), htL = lastVal(ht.ht_line);
    function chip(name, state, value, tone) {
      return "<span class='ichip " + (tone || (state === "N/A" ? "off" : "")) + "'><em>" + name +
             "</em><b>" + (value || "\u2014") + "</b>" + (state ? "<i>" + state + "</i>" : "") + "</span>";
    }
    var out = "";
    if (tbu.available && orC) {
      var side = close > 0 ? (close > orC ? "BULL" : "BEAR") : "N/A";
      out += chip("TBU OR", side, num(orC, 2), side === "BULL" ? "up" : "down");
    } else out += chip("TBU OR", "N/A", "", "off");
    if (ht.available && htL) out += chip("HALFTREND", ht.trend || "N/A", num(htL, 2), ht.trend === "BULL" ? "up" : "down");
    else out += chip("HALFTREND", "N/A", "", "off");
    if (vp.available) out += chip("VP", "POC", num(vp.poc, 2), "");
    else out += chip("VP", "N/A", "", "off");
    out += chip("VWAP", close && S.pack && S.pack.vwap ? (close > S.pack.vwap ? "ABOVE" : "BELOW") : "N/A",
                num((S.pack || {}).vwap, 2),
                (S.pack && S.pack.vwap && close > S.pack.vwap) ? "up" : "down");
    var arsi = lastVal(((tv.ursi || {}).arsi));
    if (arsi !== null) out += chip("URSI", arsi >= 62 ? "OB" : arsi <= 38 ? "OS" : "MID", num(arsi, 1),
                                   arsi >= 62 ? "down" : arsi <= 38 ? "up" : "");
    el.innerHTML = out;
  }

  function drawSpot() {
    var cv = $("#spotChart");
    if (!cv) return;
    var bars = S.bars || [];
    var empty = $("#spotEmpty");
    if (!bars.length) {
      if (empty) { empty.style.display = "block"; empty.innerHTML = "WAITING FOR THE TAPE<br><span class='dim'>the desk is building the first real bars</span>"; }
      return;
    }
    if (empty) empty.style.display = "none";

    var fc = forecastCandles();
    var pl = planLines();
    var levels = tvLevels().concat(pl.lines);
    var zones = [];
    var ob = (tvParts().order_blocks || {});
    if (S.flags.ob && ob.available) {
      (ob.zones || []).slice(-3).forEach(function (z) {
        if (isFinite(Number(z.top)) && isFinite(Number(z.bottom))) {
          zones.push({ top: Number(z.top), bottom: Number(z.bottom), kind: z.kind });
        }
      });
    }
    var tv = tvParts();
    var rsiPts = null;
    if (S.flags.rsi) {
      rsiPts = ((tv.ursi || {}).arsi) || [];
      if (!rsiPts.length) rsiPts = [];
    }

    S.spotGeom = plot(cv, {
      bars: bars,
      count: S.spotView.count,
      end: S.spotView.end,
      steps: indSteps(),
      profile: (S.flags.profile && S.intel && S.intel.profile_bins) || [],
      zones: zones,
      lines: levels,
      markers: pl.markers,
      forecast: S.flags.forecast ? fc : null,
      rsiPoints: rsiPts && rsiPts.length ? rsiPts : null,
      volume: true,
      hover: S.hover,
      tIndex: tIndex()
    });
    S.axisTags.spot = (S.spotGeom && S.spotGeom.tags) || [];

    var p2 = S.pack || {};
    html("spotLegend",
      "<span style='color:" + C.vwap + "'><i></i>VWAP <b>" + num(p2.vwap, 2) + "</b></span>" +
      "<span style='color:" + C.ema21 + "'><i></i>EMA21 <b>" + num(p2.ema21, 2) + "</b></span>" +
      "<span>RSI <b>" + num(p2.rsi, 1) + "</b></span>" +
      "<span>HT <b>" + (p2.ht_trend || "\u2014") + "</b></span>");

    safe(paintIndicators)();

    var chip = $("#fcChip");
    if (chip) {
      if (fc.length) {
        var cone = (S.tv && S.tv.cone) || {};
        chip.textContent = "FC " + fc.length + " \u00b7 " + (cone.stale ? "CACHED" : "LIVE");
        chip.className = "pill " + (cone.stale ? "a" : "g");
      } else {
        chip.textContent = "FC WARMING UP";
        chip.className = "pill a";
      }
    }
    var last = bars[bars.length - 1];
    txt("cBars", bars.length + " bars");
    txt("cLast", "last " + hhmm(last.t));
    txt("cSym", S.symbol);
    txt("cTf", S.tf);
  }

  /* ------------------------------------------------------------------ */
  /* option window                                                       */
  /* ------------------------------------------------------------------ */
  var optLiveBars = [];
  function optBarsRaw() { return optLiveBars; }
  function optBars() {
    var src = optionSource();
    return src.bars || [];
  }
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

  function sideOf(contract) {
    var m = String(contract || "").toUpperCase().match(/\b(CE|PE)\b/);
    return m ? m[1] : "";
  }

  /* One direction for the whole cockpit: an open trade wins, then the desk's
     own confirmation, then the pop-up.  The option window may NEVER show the
     opposite side, which is what produced "WAIT PE · NIFTY 25600 CE". */
  function focusSide() {
    var d = S.desk || {};
    var open = d.open || null;
    if (open && open.side) return open.side;
    var c = d.confirmation || {};
    if (c.side === "CE" || c.side === "PE") return c.side;
    var live = (S.live || {}).active_trade_state;
    if (live && /^(CE|PE)/.test(String(live))) return String(live).slice(0, 2);
    var ps = ((S.popup || {}).header || {}).side;
    if (ps === "CE" || ps === "PE") return ps;
    var ts = sideOf((S.optionTape || {}).contract);
    return ts || "";
  }

  /* Precedence: live auto-ITM tape -> live option tape -> pop-up replay.
     Any source whose side does not match the focus side is discarded. */
  function optionSource() {
    var want = focusSide();
    var tape = S.optionTape || {};
    if (liveOptionBars().length && (!want || sideOf(tape.contract) === want)) {
      return { bars: liveOptionBars(), mode: "LIVE", side: sideOf(tape.contract),
               contract: tape.contract || "", plan: (S.popup || {}).plan || {},
               lines: [], source: "auto-ITM contract" };
    }
    var p = S.popup || {};
    var pSide = ((p.header || {}).side) || ((p.plan || {}).side) || sideOf((p.header || {}).contract);
    if (p.available && Array.isArray(p.bars) && p.bars.length && (!want || pSide === want)) {
      return { bars: p.bars, mode: p.mode || "REPLAY", side: pSide,
               contract: (p.header || {}).contract || "", plan: p.plan || {},
               lines: p.lines || [], source: p.source || "" };
    }
    return { bars: [], mode: "SYNC", side: want, contract: "", plan: {}, lines: [], source: "" };
  }
  function liveOptionBars() {
    /* One forming candle is not a tape: it must not claim LIVE on its own. */
    return optLiveBars.length >= 5 ? optLiveBars : [];
  }

  function paintOptionWindow(force) {
    var win = $("#optWin");
    if (!win) return;
    var src = optionSource();
    var want = focusSide();
    txt("optWinSide", want || "—");
    cls("optWinSide", "pill " + (want === "CE" ? "g" : want === "PE" ? "r" : "b"));
    txt("optWinMode", src.mode + (src.mode === "LIVE" ? " \u00b7 BROKER PRINT" : src.mode === "REPLAY" ? " \u00b7 CACHED TAPE" : ""));
    cls("optWinMode", "pill " + (src.mode === "LIVE" ? "g" : src.mode === "REPLAY" ? "a" : "b"));
    if (!want && !src.contract && !src.bars.length) {
      txt("optWinTitle", "NO ACTIVE SIDE \u00b7 " + S.symbol);
      txt("optWinMode", "WAITING");
      cls("optWinMode", "pill b");
      txt("optWinSide", "\u2014");
      cls("optWinSide", "pill b");
      html("optWinMeta", "no confirmed bias yet \u2014 the window opens on the desk's own side only");
      var cv0 = $("#optChart"), empty0 = $("#optEmpty");
      if (empty0) {
        empty0.style.display = "block";
        empty0.innerHTML = "WAITING FOR A CONFIRMED SIDE<br><span class='dim'>no contract is fabricated while the desk is flat</span>";
      }
      if (cv0) { var f0 = fit(cv0); f0.ctx.clearRect(0, 0, f0.w, f0.h); }
      S.axisTags.opt = [];
      paintTsl(null);
      txt("optWinFoot", "the window never replays the opposite side of the bias");
      return;
    }
    txt("optWinTitle", (src.contract || (S.symbol + " " + (want || "\u2014"))) + " \u00b7 " + S.tf);
    var plan = src.plan || {};
    var meta = [];
    meta.push("STRIKE " + (plan.strike ? num(plan.strike, 0) : "—"));
    meta.push("ENTRY " + num(plan.entry_ltp, 2));
    meta.push("SL " + num(plan.initial_sl_ltp, 2));
    meta.push("TSL " + num(plan.live_tsl_ltp, 2));
    meta.push("RISK " + inr(plan.risk_inr));
    meta.push("LOTS " + (plan.lots || "—"));
    var sideNow = sideOf(src.contract) || src.side || want;
    meta.push("SIDE " + (sideNow || "—"));
    html("optWinMeta", meta.join(" \u00b7 "));

    var cv = $("#optChart");
    var empty = $("#optEmpty");
    if (!src.bars.length) {
      if (empty) {
        empty.style.display = "block";
        empty.innerHTML = "NO " + esc(want || "MATCHING") + " CONTRACT TAPE<br>" +
          "<span class='dim'>the window stays synced to the desk direction instead of replaying the opposite side</span>";
      }
      var g = cv ? cv.getContext("2d") : null;
      if (g) { var f = fit(cv); f.ctx.clearRect(0, 0, f.w, f.h); }
      S.axisTags.opt = [];
      paintTsl(null);
      txt("optWinFoot", "waiting for a real " + (want || "") + " quote · nothing is fabricated");
      return;
    }
    if (empty) empty.style.display = "none";

    var lines = (src.lines || []).map(function (l) {
      return { price: Number(l.price), label: l.label, color: l.color,
               dash: l.dash, priority: /ENTRY|SL|TSL/.test(String(l.label)) ? 2 : 3 };
    });
    if (!lines.length) {
      var prem = plan.premium || {};
      if (plan.entry_ltp) lines.push({ price: plan.entry_ltp, label: "ENTRY", color: C.entry, priority: 2 });
      if (plan.initial_sl_ltp) lines.push({ price: plan.initial_sl_ltp, label: "INITIAL SL", color: C.sl, dash: [4, 3], priority: 2 });
      if (plan.live_tsl_ltp) lines.push({ price: plan.live_tsl_ltp, label: "LIVE TSL", color: C.tsl, dash: [1, 4], priority: 2 });
      if (prem.t1 || (plan.t1 && plan.t1.ltp)) lines.push({ price: prem.t1 || plan.t1.ltp, label: "T1", color: C.t1, dash: [2, 4], priority: 3 });
      if (prem.t2 || (plan.t2 && plan.t2.ltp)) lines.push({ price: prem.t2 || plan.t2.ltp, label: "T2", color: C.t2, dash: [2, 4], priority: 4 });
      if (plan.runner && plan.runner.ltp) lines.push({ price: plan.runner.ltp, label: "RUNNER", color: "#7dd3fc", dash: [2, 4], priority: 4 });
    }

    S.optGeom = plot(cv, {
      bars: src.bars,
      count: S.optView.count,
      end: S.optView.end,
      vwap: (S.popup || {}).vwap,
      lines: lines,
      hover: S.hoverOpt,
      padB: 40,
      volume: true,
      tIndex: (function () {
        var m = {};
        for (var i = 0; i < src.bars.length; i++) m[src.bars[i].t] = i;
        return m;
      })()
    });
    S.axisTags.opt = (S.optGeom && S.optGeom.tags) || [];

    html("optLegend",
      "<span>" + esc(src.mode) + " <b>" + num(src.bars[src.bars.length - 1].c, 2) + "</b></span>" +
      "<span class='dim'>· " + src.bars.length + " BARS · " + esc(src.contract || "—") + "</span>");

    paintTsl(plan);
    txt("optWinFoot", (src.mode === "LIVE"
      ? "LIVE · every candle, Greek and premium is the broker's own print."
      : "REPLAY · real cached option tape from the desk, labelled as history. No live quote.") +
      (want && sideNow && want !== sideNow ? "  ⚠ side mismatch filtered" : ""));
  }

  function paintTsl(plan) {
    var stages = $$("#tslBar .tstage");
    if (!stages.length) return;
    var stage = 0;
    var p = plan || {};
    if (p.live_tsl_ltp && p.entry_ltp) {
      if (p.t2 && p.t2.ltp && p.live_tsl_ltp >= p.t2.ltp) stage = 3;
      else if (p.t1 && p.t1.ltp && p.live_tsl_ltp >= p.t1.ltp) stage = 2;
      else if (p.live_tsl_ltp >= p.entry_ltp) stage = 1;
    }
    stages.forEach(function (el, i) {
      el.className = "tstage" + (i < stage ? " done" : i === stage ? " active" : "");
    });
  }

  function openOptionWindow() {
    var win = $("#optWin");
    if (!win) return;
    win.hidden = false;
    paintOptionWindow(true);
  }
  function closeOptionWindow() {
    var win = $("#optWin");
    if (win) win.hidden = true;
  }

  /* ------------------------------------------------------------------ */
  /* card 1 · level-wait trigger radar                                   */
  /* ------------------------------------------------------------------ */
  function deskTrade() {
    var d = S.desk || {};
    return d.open || d.last_trade || null;
  }

  function structurePoints() {
    var out = [], tv = tvParts();
    var tbu = tv.tbu || {}, ht = tv.half_trend || {}, vp = tv.volume_profile || {};
    function push(label, v, priority) {
      var n = Number(v);
      if (isFinite(n) && n > 0) out.push({ label: label, price: n, priority: priority || 3 });
    }
    if (tbu.available) {
      push("TBU OR", tbu.or_close, 3);
      push("TBU Upper", tbu.tgt_high, 4);
      push("TBU Bottom", tbu.tgt_low, 4);
    }
    push("HalfTrend", lastVal(ht.ht_line), 3);
    if (vp.available) {
      push("VP POC", vp.poc, 3);
      push("VAH", vp.vah, 4);
      push("VAL", vp.val, 4);
    }
    var ob = tv.order_blocks || {};
    if (ob.available) {
      (ob.zones || []).slice(-2).forEach(function (z) {
        push("Flux OB " + (z.kind === "bear" ? "↓" : "↑"),
             Number(z.mid) || ((Number(z.top) + Number(z.bottom)) / 2), 4);
      });
    }
    return out;
  }

  function paintRadar() {
    var d = S.desk || {}, c = d.confirmation || {};
    var plan = d.plan || {};
    var spot = Number(S.lastSpot) || Number((S.bars.length ? S.bars[S.bars.length - 1].c : 0));
    var pts = structurePoints();
    var above = null, below = null;
    pts.forEach(function (p) {
      if (spot > 0 && p.price > spot && (!above || p.price < above.price)) above = p;
      if (spot > 0 && p.price < spot && (!below || p.price > below.price)) below = p;
    });

    var cePrice = plan.available && plan.entry_index && c.side === "CE" ? Number(plan.entry_index)
                  : (above ? above.price : null);
    var ceLabel = plan.available && plan.entry_index && c.side === "CE" ? "PLAN ENTRY"
                  : (above ? above.label : "no level above");
    var pePrice = plan.available && plan.entry_index && c.side === "PE" ? Number(plan.entry_index)
                  : (below ? below.price : null);
    var peLabel = plan.available && plan.entry_index && c.side === "PE" ? "PLAN ENTRY"
                  : (below ? below.label : "no level below");

    txt("ceZone", cePrice ? num(cePrice, 2) : "—");
    txt("peZone", pePrice ? num(pePrice, 2) : "—");
    txt("ceDist", cePrice && spot ? num(Math.abs(cePrice - spot), 1) + " pts away" : "—");
    txt("peDist", pePrice && spot ? num(Math.abs(spot - pePrice), 1) + " pts away" : "—");
    txt("ceLevel", ceLabel);
    txt("peLevel", peLabel);
    cls("zoneCe", "zone ce" + (c.side === "PE" ? " dim" : ""));
    cls("zonePe", "zone pe" + (c.side === "CE" ? " dim" : ""));

    var fired = !!(d.trigger || {}).fired;
    var state = String(c.state || d.trigger && d.trigger.state || "WAIT").toUpperCase();
    var box = $("#stateBox"), stateText, stateWhy, tone;
    var open = d.open || null;
    if (open) {
      tone = "live"; stateText = "🚀 AUTO TRADE LIVE";
      stateWhy = (open.side || "") + " " + (open.contract || "") + " · entry " + num(open.entry_premium, 2);
    } else if (fired || state === "CONFIRMED" || state === "ARMED") {
      tone = "reject"; stateText = "⚡ LEVEL REJECTING";
      stateWhy = "price rejected " + (c.side === "CE" ? ceLabel : (peLabel || "the structural level")) +
                 " · confirmation locked · waiting for the fill";
    } else {
      tone = "wait"; stateText = "⏳ WAITING FOR LEVEL";
      stateWhy = spot && (above || below)
        ? "nearest " + ((above && (!below || Math.abs(above.price - spot) <= Math.abs(spot - below.price))) ? above.label : below.label) +
          " is " + num(Math.abs(((above && (!below || Math.abs(above.price - spot) <= Math.abs(spot - below.price))) ? above.price : below.price) - spot), 1) + " pts away"
        : "price has not reached a Priority-1 structural level";
    }
    if (box) { box.className = "statebox " + tone; }
    txt("stateText", stateText);
    txt("stateWhy", stateWhy);

    var pill = $("#radarPill");
    if (pill) {
      pill.textContent = open ? "LIVE" : (fired ? "REJECT" : "WAIT");
      pill.className = "pill " + (open ? "g" : fired ? "b" : "a");
    }

    var trig = d.trigger || {};
    var tr = $("#triggerRow");
    var side = trig.side || c.side || "";
    var ttone = trig.fired ? (side === "CE" ? "up" : "down") : "warn";
    if (tr) tr.className = "triggerrow " + ttone;
    txt("trigState", trig.fired ? ("FIRED " + side) : ("TRIGGER · " + String(trig.state || "WAIT").replace(/_/g, " ")));
    txt("trigNote", trig.note || "waiting for a closed-candle rejection at a Priority-1 level");

    var ladder = pts.slice().sort(function (a, b) {
      return Math.abs(a.price - spot) - Math.abs(b.price - spot);
    }).slice(0, 5).map(function (p) {
      var dist = spot ? (p.price - spot) : 0;
      return "<div class='lrow " + (dist >= 0 ? "above" : "below") + "'>" +
        "<span>" + esc(p.label) + "</span>" +
        "<b>" + num(p.price, 2) + "</b>" +
        "<em>" + (dist >= 0 ? "+" : "−") + num(Math.abs(dist), 1) + "</em></div>";
    });
    html("ladder", ladder.join("") || "<div class='lrow'><span>no structural level published yet</span><b>—</b><em>—</em></div>");
  }

  /* ------------------------------------------------------------------ */
  /* card 2 · priority confirmation matrix                               */
  /* ------------------------------------------------------------------ */
  function paintMatrix() {
    var d = S.desk || {}, c = d.confirmation || {};
    var tv = tvParts(), tbu = tv.tbu || {}, ht = tv.half_trend || {}, vp = tv.volume_profile || {};
    var ob = tv.order_blocks || {}, cone = (S.tv || {}).cone || {}, verdict = (S.tv || {}).verdict || {};

    var p1ok = !!(c.available && (String(c.state).toUpperCase() === "CONFIRMED" || c.percent >= 70));
    cls("p1Row", "prow " + (p1ok ? "ok" : (c.available ? "wait" : "wait")));
    txt("p1State", p1ok ? "PASS" : (c.available ? "WAIT" : "N/A"));
    txt("p1Detail", c.available
      ? "OR " + num(tbu.or_close, 2) + " · HT " + (ht.trend || "—") + " " + num(lastVal(ht.ht_line), 2) +
        " · " + Math.round(Number(c.percent) || 0) + "%"
      : "opening range / HalfTrend not published");

    var p2ok = !!(vp.available && ob.available);
    cls("p2Row", "prow " + (p2ok ? "ok" : "wait"));
    txt("p2State", p2ok ? "READY" : (vp.available || ob.available ? "PART" : "N/A"));
    txt("p2Detail", "POC " + num(vp.poc, 2) + " · VAH " + num(vp.vah, 2) + " · VAL " + num(vp.val, 2) +
      " · OB " + ((ob.zones || []).length || 0));

    var up = Number(cone.up_count), down = Number(cone.down_count);
    var p3ok = !!(cone.available && isFinite(up) && isFinite(down) && (up + down) > 0);
    var biasUp = p3ok ? up >= down : false;
    cls("p3Row", "prow " + (p3ok ? (biasUp ? "ok" : "bad") : "wait"));
    txt("p3State", p3ok ? (biasUp ? "UP" : "DOWN") : "N/A");
    txt("p3Detail", p3ok
      ? up + "/" + (up + down) + " paths up · mean " + pct(cone.mean_target_pct, 2) +
        " · " + (cone.runs || 30) + " runs"
      : (cone.reason || "cone warming up"));

    txt("kUp", p3ok ? num(100 * up / Math.max(up + down, 1), 1) + "%" : "—");
    txt("kDown", p3ok ? num(100 * down / Math.max(up + down, 1), 1) + "%" : "—");
    txt("kAmp", isFinite(Number(cone.volatility_amplification_pct))
      ? num(cone.volatility_amplification_pct, 1) + "%" : "—");
    var gate = verdict.dual_gate || {};
    txt("kGate", gate.state || (gate.available === false ? "N/A" : "—"));
    txt("kAge", cone.stale ? "CACHED" : (cone.available ? "LIVE" : "—"));

    var src = [];
    if (cone.available) src.push(cone.stale ? "CACHED (last session)" : "LIVE checkpoint");
    src.push(cone.forecast_12_note || (cone.forecast_12_candles && cone.forecast_12_candles.length ? "12 hollow forecast candles" : "no candles"));
    src.push("source " + ((verdict.forecast || {}).source || cone.projection_source || "NEURAL_CHECKPOINTS"));
    txt("kNote", src.join(" · "));

    var pill = $("#matrixPill");
    if (pill) {
      var done = [p1ok, p2ok, p3ok].filter(Boolean).length;
      pill.textContent = done + "/3 PASS";
      pill.className = "pill " + (done === 3 ? "g" : done ? "a" : "b");
    }
  }

  /* ------------------------------------------------------------------ */
  /* card 3 · capital & recovery shield                                  */
  /* ------------------------------------------------------------------ */
  function paintShield() {
    var m = S.mode || {}, rails = m.risk_rails || {};
    var r = rails.rails || {};
    var hud = m.live_hud || {};
    var cap = r.max_trades_per_day || 4;
    var taken = rails.trades_today !== undefined ? rails.trades_today : (hud.trades_today || 0);
    var net = rails.net_pnl !== undefined ? rails.net_pnl : (hud.realized_today || 0);

    txt("railRisk", "≤ " + inr(r.risk_per_trade_inr || 1800));
    txt("railRiskUnit", inr(r.risk_per_lot_inr || 1200) + " per lot");
    txt("railLoss", "−" + inr(Math.abs(r.daily_net_loss_lock_inr || 3000)));
    txt("railCap", String(cap));
    txt("railCapNote", taken + " taken · " + Math.max(cap - taken, 0) + " left");
    var cool = Number(rails.cooldown_remaining_sec) || 0;
    txt("railCool", cool > 0 ? Math.ceil(cool / 60) + "m left" : ((r.cooldown_minutes || 15) + "m"));
    txt("railCoolNote", cool > 0 ? "cooldown active" : "between entries");
    txt("railSl", rails.sl_lock ? "LOCKED" : "ARMED");
    txt("railSlNote", (rails.consecutive_sl || 0) + " consecutive SL");
    txt("railTheta", (r.theta_time_stop_minutes || 15) + "m");
    cls("railSl", "rcell" + (rails.sl_lock ? " lock" : " ok"));
    cls("railLoss", "rcell" + (rails.daily_lock ? " lock" : ""));

    var open = (S.desk || {}).open || null;
    txt("posState", open ? (open.side || "OPEN") : "FLAT");
    cls("posState", open ? "up" : "flat");
    var c = (S.desk || {}).confirmation || {};
    var plan = (S.desk || {}).plan || {};
    txt("posMeta", open
      ? (open.contract || "") + " · entry " + num(open.entry_premium, 2) +
        " · SL " + num(open.stop_premium, 2) + " · " + (open.journey_state || "")
      : "no open trade · " + (c.side ? ("bias " + c.side + " · ") : "") +
        (plan.available ? ("plan " + num(plan.entry_index, 2) + " / risk " + inr(plan.risk_inr)) : "waiting for a level"));

    txt("hCap", inr(m.paper_capital !== undefined ? m.paper_capital : hud.capital));
    txt("hNet", inr(net));
    cls("hNet", net > 0 ? "up" : net < 0 ? "down" : "flat");
    txt("hTrades", taken + " / " + cap);

    var pill = $("#shieldPill");
    if (pill) {
      var strict = m.paper_mode === false ? "LIVE" : "PAPER";
      pill.textContent = strict + " = " + (rails.entries_allowed === false ? "LOCKED" : "STRICT");
      pill.className = "pill " + (rails.entries_allowed === false ? "r" : "g");
    }
    var cm = $("#chipMode");
    if (cm) cm.textContent = (m.paper_mode === false ? "LIVE" : "PAPER") + " " + inr(m.paper_capital);
  }

  /* ------------------------------------------------------------------ */
  /* readiness + feed health                                             */
  /* ------------------------------------------------------------------ */
  function paintHealth() {
    var d = S.live || {};
    var now = performance.now();
    var silent = S.liveAt ? now - S.liveAt : null;
    var dead = !S.live || silent === null || silent > 5000;
    var sock = d.socket_connected;
    var models = ((S.audit || {}).models || []).filter(function (m) { return m.model_loaded; }).length;
    var tone = dead ? "bad" : (models > 0 ? "ok" : "warn");
    var el = $("#readyDot");
    if (el) {
      el.className = "ready " + tone;
      el.title = "feed " + (sock === false ? "DOWN" : dead ? "STALE" : "LIVE") +
                 " · models " + models + "/3 loaded";
    }
    var banner = $("#feedBanner");
    if (banner) {
      var down = sock === false || dead;
      banner.hidden = !down;
      if (down) {
        txt("feedWhy", sock === false
          ? "the Upstox socket is closed — last print " + (silent !== null ? Math.round(silent / 1000) + "s ago" : "never")
          : "the feed is stale — no frame for " + (silent !== null ? Math.round(silent / 1000) + "s" : "unknown"));
      }
    }
    txt("cFeed", "feed " + (dead ? "STALE" : "LIVE") + (S.rtt ? " · " + Math.round(S.rtt) + "ms" : ""));
  }

  /* ------------------------------------------------------------------ */
  /* diagnostics                                                         */
  /* ------------------------------------------------------------------ */
  function paintDiagnostics() {
    var a = S.audit || {};
    var s = a.sanitizer || {};
    var rows = [
      ["FRAMES", num(s.frames_received, 0)],
      ["DUP DROPPED", num(s.duplicates_dropped, 0)],
      ["REJECTED", num(s.corrupt_frames_rejected, 0)],
      ["P95 LATENCY", num(s.sanitize_latency_p95_us, 0) + " µs"],
      ["SSE LATENCY", S.sseLatency ? Math.round(S.sseLatency) + " ms" : "—"],
      ["PING RTT", S.rtt ? Math.round(S.rtt) + " ms" : "—"],
      ["JS ERRORS", String(S.errors)],
      ["BARS", String(S.bars.length)],
      ["OPT BARS", String(optionSource().bars.length)]
    ];
    html("diagGrid", rows.map(function (r) {
      return "<div><small>" + r[0] + "</small><b>" + esc(r[1]) + "</b></div>";
    }).join(""));

    var tagLines = [];
    ["spot", "opt"].forEach(function (k) {
      var tags = S.axisTags[k] || [];
      var gaps = [];
      for (var i = 1; i < tags.length; i++) gaps.push(Math.round((tags[i].dy - tags[i - 1].dy) * 10) / 10);
      tagLines.push(k.toUpperCase() + " · " + tags.length + " tags · min gap " +
        (gaps.length ? Math.min.apply(null, gaps) : "n/a") + " px");
      tags.forEach(function (t) { tagLines.push("   " + t.text + " @ " + t.dy + " (p" + t.priority + ")"); });
    });
    txt("diagTags", tagLines.join("\n") || "—");

    var models = (a.models || []).map(function (m) {
      return (m.name || m.role) + " · " + (m.model_loaded ? "LIVE" : "NO WEIGHT") +
        " · " + (m.state || "") + " · " + (m.reason || "");
    });
    txt("diagModels", models.join("\n") || "model audit unavailable");

    var log = (a.log || []).slice(-8).map(function (l) {
      return (l.ts || "").slice(11, 19) + " " + (l.level || "INFO") + " " + (l.message || "");
    });
    txt("diagLog", log.join("\n") || "feed clean · no warnings");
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
      var ow = document.getElementById("optWin");
      if (ow && !ow.hidden) safe(paintOptionWindow)();
    }
    requestAnimationFrame(frame);
  }

  /* ------------------------------------------------------------------ */
  /* SSE                                                                 */
  /* ------------------------------------------------------------------ */
  var es = null;
  function openStream() {
    if (es) { try { es.close(); } catch (e) {} es = null; }
    var mygen = S.gen;
    try { es = new EventSource("/api/kronos/live-stream?symbol=" + encodeURIComponent(S.symbol)); }
    catch (e) { return; }
    es.addEventListener("tick", function (ev) {
      if (mygen !== S.gen) return;
      var d;
      try { d = JSON.parse(ev.data); } catch (e) { return; }
      S.live = d;
      S.sseLatency = performance.now() - S.liveAt;
      S.liveAt = performance.now();
      S.streamOk = !!d.socket_connected;
      if (d.tick_seq) {
        S.rateSamples.push({ t: performance.now(), seq: d.tick_seq });
        if (S.rateSamples.length > 12) S.rateSamples.shift();
      }
      safe(applyLive)(d);
      markDirty();
    });
    es.onerror = function () { S.streamOk = false; safe(paintHealth)(); };
  }

  function applyLive(d) {
    var spot = (d.spot || {}), opt = (d.option || {});
    if (spot.bar && spot.bar.t) upsertBar(S.bars, spot.bar);
    if (spot.ltp) {
      S.lastSpot = spot.ltp;
      paintRadar();
    }
    if (opt.ltp) {
      S.lastOpt = opt.ltp;
      if (opt.bar) upsertBar(optLiveBars, opt.bar);
    }
    if (d.option && d.option.contract) S.liveContract = d.option.contract;
    paintHealth();
  }

  function upsertBar(arr, bar) {
    if (!arr || !bar || !bar.t) return;
    var last = arr[arr.length - 1];
    if (last && last.t === bar.t) { arr[arr.length - 1] = bar; return; }
    if (!last || bar.t > last.t) { arr.push(bar); if (arr.length > 700) arr.shift(); return; }
    for (var i = arr.length - 1; i >= 0; i--) {
      if (arr[i].t === bar.t) { arr[i] = bar; return; }
      if (arr[i].t < bar.t) return;
    }
  }

  /* ------------------------------------------------------------------ */
  /* loaders                                                             */
  /* ------------------------------------------------------------------ */
  var loaders = [];
  function tvQuery() {
    var q = "/api/kronos/tv?symbol=" + S.symbol + "&tf=" + S.tf;
    /* Only a user-chosen layout is sent.  A default payload would open a
       second cache key and force a cold thirty-path build, which then blocks
       the desk call behind the same cold lock (2026-12-06). */
    if (S.indCustom && S.indSettings) {
      q += "&settings=" + encodeURIComponent(JSON.stringify(S.indSettings));
    }
    return q;
  }
  function startLoaders() {
    var mygen = S.gen;
    loaders.push(loop(function () {
      if (mygen !== S.gen) return Promise.resolve();
      return J("/api/kronos/tape?symbol=" + S.symbol + "&tf=" + S.tf).then(function (d) {
        if (mygen !== S.gen) return;
        S.tape = d;
        S.overlays = d.overlays || {};
        S.bars = d.bars || [];
        S.pack = d.pack || {};
        if (d.forecast) S.forecast = d.forecast;
        paintRadar();
        markDirty();
      });
    }, 3000));
    loaders.push(loop(function () {
      if (mygen !== S.gen) return Promise.resolve();
      return J(tvQuery()).then(function (d) {
        if (mygen !== S.gen) return;
        S.tv = d;
        S.popup = d.popup || null;
        var candles = ((d.option || {}).candles) || [];
        if (candles.length) {
          var norm = candles.map(normBar).filter(function (b) { return b && isFinite(b.c); });
          if (norm.length > optLiveBars.length) { optLiveBars = norm; S.optView.end = null; }
        }
        paintRadar();
        paintMatrix();
        maybeAutoOpenOption();
        markDirty();
      });
    }, 4500));
    loaders.push(loop(function () {
      if (mygen !== S.gen) return Promise.resolve();
      return J("/api/kronos/desk?symbol=" + S.symbol + "&tf=" + S.tf + "&side=AUTO").then(function (d) {
        if (mygen !== S.gen) return;
        S.desk = d;
        paintRadar();
        paintShield();
        maybeAutoOpenOption();
        markDirty();
      });
    }, 3500));
    loaders.push(loop(function () {
      if (mygen !== S.gen) return Promise.resolve();
      return J("/api/model-audit").then(function (d) {
        if (mygen !== S.gen) return;
        S.audit = d;
        paintHealth();
        if (S.diagOpen) paintDiagnostics();
      });
    }, 5000));
    loaders.push(loop(function () {
      if (mygen !== S.gen) return Promise.resolve();
      return Promise.all([J("/api/trade/mode"), J("/api/ledger")]).then(function (r) {
        if (mygen !== S.gen) return;
        S.mode = r[0] || {};
        S.ledger = r[1] || {};
        paintShield();
      });
    }, 6000));
    loaders.push(loop(function () {
      if (mygen !== S.gen) return Promise.resolve();
      return J("/api/chart-intelligence?symbol=" + S.symbol).then(function (d) {
        if (mygen !== S.gen) return;
        S.intel = d;
        markDirty();
      });
    }, 6000));
    loaders.push(loop(function () {
      if (mygen !== S.gen) return Promise.resolve();
      return J("/api/kronos/option?symbol=" + S.symbol + "&tf=" + S.tf).then(function (d) {
        if (mygen !== S.gen || !d) return;
        S.optionTape = d;
        var candles = (d.option_candles || []).map(normBar).filter(function (b) {
          return b && isFinite(b.t) && isFinite(b.c);
        });
        if (candles.length >= optLiveBars.length) { optLiveBars = candles; S.optView.end = null; }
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
            socket_connected: d.socket, tick_seq: d.tick_seq
          };
          S.lastSpot = d.spot_ltp || S.lastSpot;
          if (d.forming_spot_bar) upsertBar(S.bars, d.forming_spot_bar);
          if (d.forming_opt_bar) upsertBar(optLiveBars, d.forming_opt_bar);
          paintHealth();
          paintRadar();
          markDirty();
        });
      }
      return Promise.resolve();
    }, 600));
    loaders.push(loop(function () { safe(paintHealth)(); markDirty(); }, 1200));
  }
  function stopLoaders() { loaders.forEach(function (f) { if (typeof f === "function") f(); }); loaders = []; }

  function maybeAutoOpenOption() {
    var d = S.desk || {};
    var open = d.open || null;
    var c = d.confirmation || {};
    var key = (open && (open.entry_ts || open.contract)) || (c.state === "CONFIRMED" ? "conf:" + focusSide() : "");
    if (!key) return;
    if (S.optPinned) { openOptionWindow(); return; }
    if (S.optAutoAt && S.lastAutoKey === key) return;
    S.lastAutoKey = key;
    S.optAutoAt = performance.now();
    openOptionWindow();
  }

  /* ------------------------------------------------------------------ */
  /* chart interaction                                                   */
  /* ------------------------------------------------------------------ */
  function bindChart(cv, view, hoverKey, lenFn) {
    if (!cv) return;
    cv.addEventListener("wheel", function (e) {
      e.preventDefault();
      var bar = view.count > 80 ? 8 : 4;
      view.count = Math.max(24, Math.min(320, view.count + (e.deltaY > 0 ? bar : -bar)));
      markDirty();
    }, { passive: false });
    var drag = null;
    cv.addEventListener("pointerdown", function (e) {
      try { cv.setPointerCapture(e.pointerId); } catch (err) {}
      drag = { x: e.clientX, startEnd: view.end };
      cv.style.cursor = "grabbing";
    });
    cv.addEventListener("pointermove", function (e) {
      var r = cv.getBoundingClientRect();
      var h = { x: e.clientX - r.left, y: e.clientY - r.top };
      S[hoverKey] = h;
      if (drag) {
        var geom = hoverKey === "hover" ? S.spotGeom : S.optGeom;
        if (geom) {
          var barsPerPx = geom.count / geom.plotW;
          var shift = Math.round((e.clientX - drag.x) * barsPerPx);
          var total = lenFn ? lenFn() : S.bars.length;
          var target = drag.startEnd === null ? (total - 1) : drag.startEnd;
          view.end = Math.max(geom.count - 1, Math.min(total - 1, target - shift));
        }
      }
      paintCrosshair(h, hoverKey);
      markDirty();
    });
    cv.addEventListener("pointerup", function () { drag = null; cv.style.cursor = "crosshair"; });
    cv.addEventListener("pointerleave", function () { S[hoverKey] = null; markDirty(); });
    cv.addEventListener("dblclick", function () { view.end = null; view.count = 150; markDirty(); });
    cv.style.cursor = "crosshair";
  }

  function paintCrosshair(h, key) {
    var geom = key === "hover" ? S.spotGeom : S.optGeom;
    var box = key === "hover" ? $("#spotOHLCBox") : $("#optOHLCBox");
    if (!geom || !box) return;
    var bars = key === "hover" ? S.bars : optBars();
    if (h.x < 8 || h.x > 8 + geom.plotW) { box.style.display = "none"; return; }
    var idx = Math.floor((h.x - 8) / geom.step) + geom.start;
    if (idx < geom.start || idx > geom.end || !bars[idx]) { box.style.display = "none"; return; }
    var b = bars[idx];
    var text = "<b>" + hhmm(b.t) + "</b> O " + num(b.o, 2) + " H " + num(b.h, 2) +
      " L " + num(b.l, 2) + " C " + num(b.c, 2) + " V " + num(b.v, 0);
    box.style.display = "block";
    box.innerHTML = text;
  }

  /* ------------------------------------------------------------------ */
  /* UI                                                                  */
  /* ------------------------------------------------------------------ */
  var INDICATORS = [
    { key: "tbu", name: "TBU OR Levels", note: "opening range + targets" },
    { key: "optionmate", name: "OptionMate + ADR", note: "trend decider composite" },
    { key: "vwap", name: "VWAP + Bands", note: "session mean" },
    { key: "half_trend", name: "HalfTrend", note: "2-candle trailing rail" },
    { key: "ursi", name: "Ultimate RSI", note: "LuxAlgo parity" }
  ];

  function loadIndSettings() {
    var base = { priority: INDICATORS.map(function (x) { return x.key; }),
                 enabled: {}, inputs: {} };
    INDICATORS.forEach(function (x) { base.enabled[x.key] = true; });
    try {
      var raw = JSON.parse(localStorage.getItem("kronos.ind") || "null");
      if (raw && Array.isArray(raw.priority)) {
        raw.priority.forEach(function (k) { if (base.enabled[k] === undefined) base.enabled[k] = true; });
        base.priority = raw.priority;
        base.enabled = Object.assign(base.enabled, raw.enabled || {});
      }
    } catch (e) {}
    return base;
  }

  function saveIndSettings(s) {
    S.indSettings = s;
    try { localStorage.setItem("kronos.ind", JSON.stringify(s)); } catch (e) {}
  }

  function renderIndModal() {
    var cur = S.indSettings || loadIndSettings();
    var inputs = (S.tv || {}).inputs || {};
    html("indList", INDICATORS.map(function (x) {
      var rank = cur.priority.indexOf(x.key) + 1 || 5;
      var on = cur.enabled[x.key] !== false;
      var keys = Object.keys(inputs[x.key] || {}).slice(0, 8);
      return "<div class='indrow'>" +
        "<input type='checkbox' data-ind='" + x.key + "' " + (on ? "checked" : "") + " />" +
        "<div class='nm'><b>" + esc(x.name) + "</b><small>" + esc(x.note) +
        (keys.length ? " · " + esc(keys.join(", ")) : "") + "</small></div>" +
        "<select data-rank='" + x.key + "'>" +
        [1, 2, 3, 4, 5].map(function (n) {
          return "<option value='" + n + "' " + (n === rank ? "selected" : "") + ">P" + n + "</option>";
        }).join("") + "</select></div>";
    }).join(""));
  }

  function bindUI() {
    var syms = $("#syms");
    if (syms) syms.addEventListener("click", function (e) {
      var b = e.target.closest("button[data-sym]");
      if (!b) return;
      var sym = b.getAttribute("data-sym");
      if (sym === S.symbol) return;
      S.symbol = sym;
      S.gen++;
      stopLoaders();
      S.tape = S.tv = S.popup = S.audit = S.intel = null;
      S.desk = null; S.live = null; S.bars = []; S.overlays = {}; S.forecast = null;
      S.spotView.end = null; S.optView.end = null; S.lastSpot = 0; S.lastOpt = 0;
      optLiveBars = [];
      $$("#syms button").forEach(function (x) { x.setAttribute("aria-selected", x === b ? "true" : "false"); });
      txt("cSym", sym);
      markDirty();
      openStream();
      startLoaders();
    });

    var tf = $("#tfTabs");
    if (tf) tf.addEventListener("click", function (e) {
      var b = e.target.closest("button[data-tf]");
      if (!b) return;
      var v = b.getAttribute("data-tf");
      if (v === S.tf) return;
      S.tf = v;
      S.gen++;
      stopLoaders();
      S.bars = []; S.spotView.end = null;
      $$("#tfTabs button").forEach(function (x) { x.setAttribute("aria-selected", x === b ? "true" : "false"); });
      txt("cTf", v);
      startLoaders();
      markDirty();
    });

    [["#ovTbu", "tbu"], ["#ovHt", "ht"], ["#ovProfile", "profile"], ["#ovOb", "ob"],
     ["#ovVwap", "vwap"], ["#ovEma", "ema"], ["#ovForecast", "forecast"],
     ["#ovPlan", "plan"], ["#ovRsi", "rsi"]].forEach(function (pair) {
      var el = $(pair[0]);
      if (!el) return;
      el.addEventListener("click", function () {
        S.flags[pair[1]] = !S.flags[pair[1]];
        el.setAttribute("aria-pressed", S.flags[pair[1]] ? "true" : "false");
        markDirty();
      });
    });

    var zi = $("#zoomIn"); if (zi) zi.addEventListener("click", function () { S.spotView.count = Math.max(24, S.spotView.count - 20); markDirty(); });
    var zo = $("#zoomOut"); if (zo) zo.addEventListener("click", function () { S.spotView.count = Math.min(320, S.spotView.count + 20); markDirty(); });
    var zf = $("#zoomFit"); if (zf) zf.addEventListener("click", function () {
      S.spotView = { count: 150, end: null }; S.optView = { count: 90, end: null }; markDirty();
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

    var expand = $("#spotExpand");
    if (expand) expand.addEventListener("click", function () {
      var card = $("#chartZone");
      if (!card) return;
      var on = card.classList.toggle("expanded");
      expand.setAttribute("aria-pressed", on ? "true" : "false");
      expand.textContent = on ? "✕ CLOSE" : "⛶ FULL";
      markDirty();
    });
    document.addEventListener("keydown", function (e) {
      if (e.key !== "Escape") return;
      var card = $("#chartZone");
      if (card && card.classList.contains("expanded")) {
        card.classList.remove("expanded");
        if (expand) { expand.setAttribute("aria-pressed", "false"); expand.textContent = "⛶ FULL"; }
        markDirty();
      }
      closeInvoice();
      if (!S.optPinned) closeOptionWindow();
      var im = $("#indModal"); if (im) im.hidden = true;
    });

    var ob = $("#optBtn"); if (ob) ob.addEventListener("click", function () {
      var w = $("#optWin");
      if (w && !w.hidden) closeOptionWindow(); else openOptionWindow();
    });
    var oc = $("#optWinClose"); if (oc) oc.addEventListener("click", function () { S.optPinned = false; closeOptionWindow(); });
    var op = $("#optWinPin"); if (op) op.addEventListener("click", function () {
      S.optPinned = !S.optPinned;
      op.setAttribute("aria-pressed", S.optPinned ? "true" : "false");
    });
    bindDrag();

    var ib = $("#indBtn"); if (ib) ib.addEventListener("click", function () {
      renderIndModal();
      var m = $("#indModal"); if (m) m.hidden = false;
    });
    var ic = $("#indClose"); if (ic) ic.addEventListener("click", function () { $("#indModal").hidden = true; });
    var ia = $("#indApply"); if (ia) ia.addEventListener("click", function () {
      var cur = S.indSettings || loadIndSettings();
      cur.enabled = {};
      $$("#indList input[data-ind]").forEach(function (el) { cur.enabled[el.getAttribute("data-ind")] = el.checked; });
      var order = {};
      $$("#indList select[data-rank]").forEach(function (el) { order[el.getAttribute("data-rank")] = Number(el.value); });
      cur.priority = Object.keys(order).sort(function (a, b) { return order[a] - order[b]; });
      saveIndSettings(cur);
      S.indCustom = true;
      $("#indModal").hidden = true;
      S.gen++; stopLoaders(); startLoaders();
      markDirty();
    });
    var ir = $("#indReset"); if (ir) ir.addEventListener("click", function () {
      try { localStorage.removeItem("kronos.ind"); } catch (e) {}
      S.indCustom = false;
      S.indSettings = loadIndSettings();
      renderIndModal();
      S.gen++; stopLoaders(); startLoaders();
    });

    var db = $("#diagBtn"); if (db) db.addEventListener("click", function () {
      var dr = $("#diagDrawer");
      S.diagOpen = dr.hidden;
      dr.hidden = !S.diagOpen;
      db.setAttribute("aria-pressed", S.diagOpen ? "true" : "false");
      if (S.diagOpen) paintDiagnostics();
    });
    var dc = $("#diagClose"); if (dc) dc.addEventListener("click", function () {
      $("#diagDrawer").hidden = true; S.diagOpen = false;
      var btn = $("#diagBtn"); if (btn) btn.setAttribute("aria-pressed", "false");
    });

    var kb = $("#killBtn"); if (kb) kb.addEventListener("click", function () {
      if (!window.confirm("FLATTEN ALL and latch the desk? New entries stop until released.")) return;
      POST("/api/kronos/kill", { confirm: true }).then(function (r) {
        window.alert(r.ok ? "KILL ENGAGED — desk latched, positions flattening." :
                            "KILL FAILED: " + ((r.body || {}).reason || "unknown"));
      }).catch(function (e) { window.alert("KILL FAILED: " + e); });
    });

    var modal = $("#invModal");
    if (modal) modal.addEventListener("click", function (e) { if (e.target === modal) closeInvoice(); });
  }

  function bindDrag() {
    var win = $("#optWin"), bar = $("#optWinBar");
    if (!win || !bar) return;
    var drag = null;
    bar.addEventListener("pointerdown", function (e) {
      if (e.target.closest("button")) return;
      var r = win.getBoundingClientRect();
      drag = { x: e.clientX - r.left, y: e.clientY - r.top };
      try { bar.setPointerCapture(e.pointerId); } catch (err) {}
    });
    bar.addEventListener("pointermove", function (e) {
      if (!drag) return;
      var x = Math.max(0, Math.min(window.innerWidth - 220, e.clientX - drag.x));
      var y = Math.max(0, Math.min(window.innerHeight - 80, e.clientY - drag.y));
      win.style.left = x + "px";
      win.style.top = y + "px";
      S.optDragged = true;
    });
    bar.addEventListener("pointerup", function () { drag = null; });
  }

  /* ------------------------------------------------------------------ */
  /* invoice (kept from the desk's own ledger)                           */
  /* ------------------------------------------------------------------ */
  function money(v) {
    var n = Number(v);
    if (!isFinite(n)) return "\u2014";
    return "\u20b9" + n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function openInvoice(trade) {
    if (!trade) return;
    var modal = $("#invModal"), sheet = $("#invSheet");
    if (!modal || !sheet) return;
    S.invOpen = trade;
    var c = trade.confirmation || {}, p = trade.plan || {};
    var tbu = c.tbu || {}, ht = c.halftrend || {}, mv = c.model || {};
    var booked = trade.bookings || [];
    var net = Number(trade.net_inr) || 0;
    var rows = booked.map(function (b) {
      return "<tr><td>" + esc(new Date((b.ts || 0) * 1000 + 19800000).toISOString().slice(11, 19)) + "</td>" +
        "<td>" + esc(b.reason || "") + "</td><td class='r'>" + num(b.index, 2) + "</td>" +
        "<td class='r'>" + money(b.premium) + "</td><td class='r'>" + money(b.gross_inr) + "</td>" +
        "<td class='r'>" + money(b.costs_inr) + "</td><td class='r'>" + money(b.net_inr) + "</td></tr>";
    }).join("");
    sheet.innerHTML =
      "<div class='top'><div><h2>TRADE INVOICE</h2><small>KRONOS PRO V6 · PAPER · one position at a time</small></div>" +
      "<div style='text-align:right'><button class='closex' id='invClose'>✕</button></div></div>" +
      "<div class='indlist' style='gap:6px'>" +
      "<div class='indrow'><div class='nm'><b>" + esc(trade.contract || "—") + "</b><small>" +
      esc(trade.day || "") + " · " + esc(trade.side || "") + " · " + (trade.exit_ts ? "CLOSED" : "OPEN") + "</small></div></div>" +
      "<div class='indrow'><div class='nm'><b>ENTRY → EXIT</b><small>" + money(trade.entry_premium) + " → " +
      (trade.exit_premium ? money(trade.exit_premium) : "—") + "</small></div></div>" +
      "<div class='indrow'><div class='nm'><b>NET P&L</b><small style='color:" + (net >= 0 ? "#3ce3a4" : "#ff7288") + "'>" +
      money(net) + " · gross " + money(trade.gross_inr) + " · costs " + money(trade.costs_inr) + "</small></div></div>" +
      "<div class='indrow'><div class='nm'><b>CONFIRMATION</b><small>TBU " + esc(tbu.side || "—") + " OR " + num(tbu.or_close, 2) +
      " · HT " + esc(ht.trend || "—") + " · model " + esc(mv.state || "MISSING") + "</small></div></div>" +
      "</div><div class='indlist' style='padding-top:0'><table style='width:100%;font-family:var(--mono);font-size:11.5px;border-collapse:collapse'>" +
      "<tr style='color:var(--dim)'><th align='left'>TIME</th><th align='left'>REASON</th><th align='right'>INDEX</th>" +
      "<th align='right'>PREMIUM</th><th align='right'>GROSS</th><th align='right'>COSTS</th><th align='right'>NET</th></tr>" +
      (rows || "<tr><td colspan='7'>open · nothing booked yet</td></tr>") + "</table></div>" +
      "<div class='foot'><span>⚠ PAPER INVOICE — no exchange order was placed. Charges are the Indian cost model, and the -₹3,000 net lock applies to the day, not to this trade.</span></div>";
    modal.hidden = false;
    var close = $("#invClose");
    if (close) close.addEventListener("click", closeInvoice);
  }
  function closeInvoice() {
    var modal = $("#invModal");
    if (modal) modal.hidden = true;
    S.invOpen = null;
  }

  /* ------------------------------------------------------------------ */
  /* boot                                                                */
  /* ------------------------------------------------------------------ */
  function boot() {
    requestAnimationFrame(frame);
    S.theme = document.documentElement.dataset.theme === "light" ? "light" : "dark";
    S.indCustom = false;
    try { S.indCustom = !!localStorage.getItem("kronos.ind"); } catch (e) { S.indCustom = false; }
    S.indSettings = S.indCustom ? loadIndSettings() : null;
    var tb = $("#themeBtn");
    if (tb) {
      tb.textContent = S.theme === "light" ? "DARK" : "LIGHT";
      tb.setAttribute("aria-pressed", S.theme === "light" ? "true" : "false");
    }
    safe(bindUI)();
    safe(openStream)();
    safe(startLoaders)();
    setInterval(function () { txt("clock", istClock()); }, 1000);
    txt("clock", istClock());
    window.addEventListener("resize", markDirty);

    /* read-only seam for automated proof */
    window.__kronos = function () {
      var gi = $("#indStrip");
      var diag = $("#diagDrawer");
      return {
        version: "v6",
        symbol: S.symbol, tf: S.tf,
        bars: S.bars.length, optBars: optionSource().bars.length,
        live: !!S.live, errors: S.errors, rtt: S.rtt,
        sseLatency: S.sseLatency,
        spot: S.lastSpot,
        focusSide: focusSide(),
        optionSide: sideOf(optionSource().contract) || optionSource().side || "",
        optionMode: optionSource().mode,
        forecast: forecastCandles().length,
        coneAvailable: !!((S.tv || {}).cone || {}).available,
        coneStale: !!((S.tv || {}).cone || {}).stale,
        indChips: gi ? gi.children.length : 0,
        axisTags: S.axisTags,
        tagMinGap: (function () {
          var out = {};
          ["spot", "opt"].forEach(function (k) {
            var t = S.axisTags[k] || [], gaps = [];
            for (var i = 1; i < t.length; i++) gaps.push(t[i].dy - t[i - 1].dy);
            out[k] = gaps.length ? Math.min.apply(null, gaps) : null;
          });
          return out;
        })(),
        tagsInside: (function () {
          var out = {};
          ["spot", "opt"].forEach(function (k) {
            var t = S.axisTags[k] || [];
            out[k] = t.every(function (x) { return isFinite(x.dy); });
          });
          return out;
        })(),
        diagHidden: diag ? diag.hidden : null,
        frames: frames, draws: draws,
        modelsLoaded: ((S.audit || {}).models || []).filter(function (m) { return m.model_loaded; }).length,
        deskState: ((S.desk || {}).confirmation || {}).state || null,
        deskSide: ((S.desk || {}).confirmation || {}).side || null,
        riskRails: (S.mode || {}).risk_rails || null,
        theme: S.theme
      };
    };
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
