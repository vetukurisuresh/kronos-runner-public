/* KRONOS PRO WORKSPACE — Upstox-inspired shell.
 * High-frequency ticks are coalesced into one requestAnimationFrame paint.
 * Feature panels live in modals and are only repainted while their modal is open.
 */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const e = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
  const n = (v, d = 0) => {
    const x = Number(v);
    return Number.isFinite(x) ? x.toLocaleString('en-IN', { maximumFractionDigits: d }) : '—';
  };
  const money = (v) => (Number(v) < 0 ? '-' : '') + '₹' + n(Math.abs(Number(v) || 0), 0);
  const pct = (v) => Number.isFinite(Number(v)) ? Number(v).toFixed(1) + '%' : '—';
  const symbol = () => {
    try { return String(SYMBOL || 'NIFTY'); } catch (_) { return 'NIFTY'; }
  };
  /* Direct GitHub runner edge: all /api routes can be globally prefixed. */
  const edgeBase = () => {
    try { return String(window.EDGE_BASE_URL || '').replace(/\/+$/, ''); }
    catch (_) { return ''; }
  };
  const edgeApi = (path) => {
    const route = String(path || '');
    if (route.indexOf('/api/') !== 0) return route;
    const base = edgeBase();
    return base ? base + route : route;
  };
  const stash = $('proNodeStash');
  const modal = $('proModal');
  const body = $('proModalBody');
  const isOpen = (key) => !!active && (!key || active === key);
  let active = null;
  let mounted = [];
  let raf = 0;
  let paintTimer = 0;
  let pending = null;

  /* ---- Chart Studio: persisted, per-user visual control ------------------ */
  const STYLE_KEY = 'kronos.chartStyle.v1';
  const STYLE_DEFAULTS = {
    bull: '#10B981', bear: '#F43F5E', bullRev: '#00E5FF', bearRev: '#D946EF',
    hollow: false, reversal: true, corridor: true, volume: true, autoFollow: false,
  };
  let STYLE = Object.assign({}, STYLE_DEFAULTS);
  let styleApplied = false;
  try {
    const saved = JSON.parse(localStorage.getItem(STYLE_KEY) || '{}');
    Object.keys(STYLE_DEFAULTS).forEach((k) => {
      if (saved[k] != null && typeof saved[k] === typeof STYLE_DEFAULTS[k]) STYLE[k] = saved[k];
    });
  } catch (_) { /* private mode or corrupt value: keep defaults */ }

  function saveStyle() {
    try { localStorage.setItem(STYLE_KEY, JSON.stringify(STYLE)); } catch (_) { /* no-op */ }
  }
  function autoFollowOn() { return !!STYLE.autoFollow; }
  function corridorOn() { return !!STYLE.corridor; }

  function applyChartStyle() {
    if (typeof SERIES === 'undefined' || !SERIES.spot || !SERIES.spot.candle) return;
    const cs = SERIES.spot.candle, co = SERIES.opt && SERIES.opt.candle;
    const common = {
      upColor: STYLE.hollow ? 'rgba(0,0,0,0)' : STYLE.bull,
      downColor: STYLE.hollow ? 'rgba(0,0,0,0)' : STYLE.bear,
      borderVisible: true,
      borderUpColor: STYLE.bull, borderDownColor: STYLE.bear,
      wickUpColor: STYLE.bull, wickDownColor: STYLE.bear,
    };
    try { cs && cs.applyOptions(common); } catch (_) {}
    try { co && co.applyOptions(common); } catch (_) {}
    styleApplied = true;
    try {
      if (SERIES.spot.volume) SERIES.spot.volume.applyOptions({ visible: !!STYLE.volume });
      if (SERIES.opt.volume) SERIES.opt.volume.applyOptions({ visible: !!STYLE.volume });
    } catch (_) {}
    try {
      [SERIES.spot.p10, SERIES.spot.p90, SERIES.spot.median].forEach((s) => s && s.applyOptions({ visible: !!STYLE.corridor }));
    } catch (_) {}
    const so = $('overlaySpot'), oo = $('overlayOpt');
    if (so) so.style.display = '';
    if (oo) oo.style.display = '';
    if (!STYLE.corridor) { try { CONE.sig = ''; } catch (_) {} }
  }

  function syncStyleControls() {
    const pairs = [['csBull', 'bull', 'csBullHex'], ['csBear', 'bear', 'csBearHex'], ['csBullRev', 'bullRev', 'csBullRevHex'], ['csBearRev', 'bearRev', 'csBearRevHex']];
    pairs.forEach(([id, key, hexId]) => {
      const input = $(id), code = $(hexId);
      if (input) input.value = STYLE[key];
      if (code) code.textContent = STYLE[key].toUpperCase();
    });
    [['csHollow', 'hollow'], ['csReversal', 'reversal'], ['csCorridor', 'corridor'], ['csVolume', 'volume'], ['csAutoFollow', 'autoFollow']].forEach(([id, key]) => {
      const input = $(id); if (input) input.checked = !!STYLE[key];
    });
  }

  function fitCharts() {
    if (typeof CHARTS === 'undefined') return;
    try { if (CHARTS.spot) CHARTS.spot.__userPanned = false; if (CHARTS.opt) CHARTS.opt.__userPanned = false; } catch (_) {}
    try { CHARTS.spot && CHARTS.spot.timeScale().fitContent(); } catch (_) {}
    try { CHARTS.opt && CHARTS.opt.timeScale().fitContent(); } catch (_) {}
    try { if (typeof updateDateAxis === 'function') { updateDateAxis('spot'); updateDateAxis('opt'); } } catch (_) {}
  }

  function toggleStudio(force) {
    const card = $('proChartStudio');
    if (!card) return;
    const show = force == null ? card.hidden : !!force;
    card.hidden = !show;
  }

  function bindChartStudio() {
    const card = $('proChartStudio');
    if (!card) return;
    syncStyleControls();
    document.querySelectorAll('[data-chart-studio]').forEach((b) => b.addEventListener('click', (ev) => {
      ev.preventDefault(); ev.stopPropagation();
      toggleStudio();
    }));
    const closeBtn = $('csClose');
    if (closeBtn) closeBtn.addEventListener('click', () => toggleStudio(false));
    [['csBull', 'bull', 'csBullHex'], ['csBear', 'bear', 'csBearHex'], ['csBullRev', 'bullRev', 'csBullRevHex'], ['csBearRev', 'bearRev', 'csBearRevHex']].forEach(([id, key, hexId]) => {
      const input = $(id);
      if (!input) return;
      input.addEventListener('input', () => {
        STYLE[key] = input.value;
        const code = $(hexId); if (code) code.textContent = input.value.toUpperCase();
        saveStyle(); applyChartStyle(); drawSpot(); drawOption();
      });
    });
    [['csHollow', 'hollow'], ['csReversal', 'reversal'], ['csCorridor', 'corridor'], ['csVolume', 'volume'], ['csAutoFollow', 'autoFollow']].forEach(([id, key]) => {
      const input = $(id);
      if (!input) return;
      input.addEventListener('change', () => {
        STYLE[key] = !!input.checked; saveStyle(); applyChartStyle();
        if (key === 'autoFollow' && STYLE.autoFollow) fitCharts();
        drawSpot(); drawOption();
      });
    });
    const fit = $('csFit'); if (fit) fit.addEventListener('click', fitCharts);
    const reset = $('csReset');
    if (reset) reset.addEventListener('click', () => {
      STYLE = Object.assign({}, STYLE_DEFAULTS); saveStyle(); syncStyleControls(); applyChartStyle(); fitCharts(); drawSpot(); drawOption();
    });
    document.addEventListener('pointerdown', (ev) => {
      if (card.hidden) return;
      if (card.contains(ev.target) || (ev.target.closest && ev.target.closest('[data-chart-studio]'))) return;
      toggleStudio(false);
    });
  }

  function updateLevels(t) {
    const lv = (t && t.chart_levels) || {};
    const tradeOpen = String((((t || {}).active_trade || {}).status) || '').toUpperCase() === 'OPEN';
    const put = (id, v, key) => {
      const el = $(id); if (!el) return;
      const ov = (window.__kronosLevelOverrides || {})[key];
      if (el.tagName === 'INPUT') {
        // While flat, an execution bracket must not be pre-computed or carried
        // forward from an old plan.  The backend already sends nulls; clearing
        // here also removes any stale manual override from the previous trade.
        if (!tradeOpen) {
          if (document.activeElement !== el) el.value = '';
          return;
        }
        if (document.activeElement !== el && (ov == null || ov === '')) {
          el.value = v == null || !Number.isFinite(Number(v)) ? '' : String(Number(v));
        }
        return;
      }
      el.textContent = v == null || !Number.isFinite(Number(v)) ? '—' : n(v, 2);
    };
    put('optLevelEntry', lv.entry, 'entry');
    put('optLevelSl', lv.sl, 'sl');
    put('optLevelT1', lv.t1, 't1');
    put('optLevelT2', lv.t2, 't2');
    if ($('levelStageTitle')) $('levelStageTitle').textContent = tradeOpen ? '🔒 Levels locked at execution' : '⏳ Waiting for model decision';
    if ($('levelStageSub')) $('levelStageSub').textContent = tradeOpen ? 'ENTRY / SL / T1 / T2 frozen' : 'No bracket before execution';
    if ($('optStripStatus')) $('optStripStatus').textContent = tradeOpen
      ? '🔒 ENTRY / SL / T1 / T2 LOCKED · LIVE POSITION'
      : '⏳ WAITING FOR 2-OF-3 MODEL CONFIRMATION — LEVELS LOCK AT EXECUTION';
  }

  const META = {
    sniper: ['🔥 CORE TRADING ENGINE · PRIORITY 1', '🎯 Reversal & SMC Sniper (₹65K)', 'Macro pool arbitration, 5-point reversal checklist, SMC order block / FVG wait-zone and Greek Taylor T1/T2/Gear-5 targets.'],
    scalp: ['🔥 CORE TRADING ENGINE · PRIORITY 1', '⚡ Smart Scalper (₹35K)', 'Fast-sleeve modes, house-money compounding, CE/PE scalp statistics and the live mutex state.'],
    parallel: ['🔥 CORE TRADING ENGINE · PRIORITY 1', '🛰️ Parallel Alpha Radar (5 Engines)', 'Five independent quant engines: parity discount, 3-second lead-lag, heavyweight tsunami, coiled spring and index rotator.'],
    hero: ['🔥 CORE TRADING ENGINE · PRIORITY 1', '💥 Expiry Zero-to-Hero', 'Gamma blast scanner, HeroScore ranker, trapped-writer fuel and AUTO / FORCE ON / OFF controls.'],
    brain: ['🧠 AI BRAIN & TELEMETRY · PRIORITY 2', '🎚️ Bull/Bear Oscillator & 3 Models', '78% institutional confirmation border plus the three Telugu KRONOS models (102M / 25M / 4M).'],
    speed: ['🧠 AI BRAIN & TELEMETRY · PRIORITY 2', '📜 Millisecond Brain Log & Speed', 'Live ticks/s, wire latency, scan Hz, six data-pipe health rows and the pausable Telugu narration terminal.'],
    ai: ['🧠 AI SCANNER & FORECAST · LIVE', '🧠 AI Scanner & 12-Candle Forecast', 'Three model probabilities, six Upstox pipes, SMC structure and the live Telugu decision feed.'],
    health: ['📡 UPSTOX SYNC & DATA AUDIT · PRIORITY 3', '✅ 08:40 AM Health Checks', 'Six-point green-check readiness: token, runner, Cloudflare edge, V3 socket, 512 bars and three models.'],
    audit: ['📡 UPSTOX SYNC & DATA AUDIT · PRIORITY 3', '🔬 Full-Spectrum & 8/8 Model Audit', 'Eleven-strike PCR/max-pain, option Greeks, five-level OBI and the complete 8/8 model input matrix.'],
    ledger: ['📊 JOURNAL & REPORTS · PRIORITY 4', '📒 Trade Ledger & Calendar', 'Interactive trade history and the P&L calendar.'],
    journal: ['📊 JOURNAL & REPORTS · PRIORITY 4', '📄 8K Pro Journal PDF', 'One-click A4 PDF dossier with the inline chart viewer.'],
  };

  const NODES = {
    sniper: ['sniperStrip'],
    scalp: ['scalperStrip'],
    parallel: ['parallelAlpha'],
    hero: ['heroStrip'],
    brain: [],
    speed: [],
    ai: [],
    health: ['autopilotBar'],
    audit: ['fullSpectrum', 'brainAudit'],
  };

  function unmount() {
    mounted.forEach((node) => {
      try {
        node.style.removeProperty('display');
        stash.appendChild(node);
      } catch (_) { /* keep going */ }
    });
    mounted = [];
  }

  function mountNode(node) {
    if (!node) return;
    node.hidden = false;
    body.appendChild(node);
    node.style.setProperty('display', 'block', 'important');
    mounted.push(node);
  }

  function mountXray(selectors) {
    selectors.forEach((sel) => {
      const node = document.querySelector(sel);
      if (!node) return;
      node.hidden = false;
      body.appendChild(node);
      node.style.removeProperty('display');
      mounted.push(node);
    });
  }

  function gate() {
    const t = pending || {};
    const g = t.data_gate || (t.master_arbitrator && t.master_arbitrator.data_gate) || {};
    // The arbitrator publishes allowed/status; older payloads also carried live.
    const live = g.live != null ? !!g.live : (g.allowed === true || String(g.status || '').toUpperCase() === 'LIVE');
    return { live, allowed: g.allowed !== false && live, reason: g.reason || 'LIVE DATA REQUIRED' };
  }

  function selectedCandidate(t) {
    const a = (t && t.master_arbitrator) || {};
    return ((a.sleeve_b || {}).selected) || ((a.sleeve_a || {}).selected) || {};
  }

  function candidateRows(t) {
    const a = (t && t.master_arbitrator) || {};
    const rows = [];
    ['sleeve_b', 'sleeve_a'].forEach((key) => {
      const s = a[key] || {};
      const c = s.candidates || [];
      const list = Array.isArray(c) ? c : Object.keys(c).map((k) => c[k]);
      list.forEach((v) => rows.push(Object.assign({ sleeve: key === 'sleeve_b' ? 'B ₹65K' : 'A ₹35K' }, v || {})));
    });
    return rows.sort((x, y) => Number(y.edge_score || 0) - Number(x.edge_score || 0));
  }

  function arbSummary(t) {
    const g = gate();
    const s = selectedCandidate(t);
    const bull = Number((t.model_oscillator || {}).bullish_upside_prob_pct || 0);
    const fallbackEdge = s.edge_score != null ? Number(s.edge_score)
      : (bull > 0 ? Math.max(bull, 100 - bull) : null);
    const edgeText = fallbackEdge == null ? '—'
      : (Number.isInteger(fallbackEdge) ? fallbackEdge.toFixed(0) : fallbackEdge.toFixed(1));
    const threshold = s.threshold == null ? '78' : Number(s.threshold).toFixed(0);
    return `<div class="pro-card">
      <h3>Master Signal Arbitrator · 0–100 Edge Score</h3>
      <div class="pro-kv"><span>Data Gate</span><b class="${g.allowed ? 'pro-good' : 'pro-bad'}">${g.allowed ? 'PASS · ZERO DUMMY' : 'BLOCKED_BY_DATA_GATE'}</b></div>
      <div class="pro-kv"><span>Winning engine</span><b>${e(s.engine || (g.allowed ? 'SCANNING LIVE' : 'WAITING FOR VALID SETUP'))}</b></div>
      <div class="pro-kv"><span>Edge score / threshold</span><b>${edgeText} / ${threshold}</b></div>
      <div class="pro-kv"><span>Reason</span><b>${e(s.reason || g.reason)}</b></div>
      <div class="pro-english" style="margin-top:9px">The highest validated engine is routed immediately. A lower-priority checklist cannot veto an A+ setup.</div>
      <div class="pro-telugu">అత్యధిక స్కోర్ ఉన్న ఇంజిన్ వెంటనే ఎంపిక అవుతుంది. తక్కువ ప్రాధాన్యత చెక్‌లిస్ట్ A+ ట్రేడ్‌ను ఆపదు.</div>
    </div>`;
  }

  function scoreTable(t) {
    const rows = candidateRows(t);
    if (!rows.length) return '<div class="pro-card"><h3>Candidate Ranking</h3><p class="pro-warn">No candidate published yet. Waiting for a live V3 tick and a valid closed candle.</p><div class="te">లైవ్ V3 టిక్ మరియు పూర్తి క్యాండిల్ కోసం వేచి ఉంది.</div></div>';
    const liveGate = gate().allowed;
    return `<div class="pro-card"><h3>Candidate Ranking · Live Arbitration</h3>
      <div class="pro-stack">${rows.slice(0, 8).map((r) => {
        const score = Number(r.edge_score || 0);
        const fallback = Number(r.probability_confidence_pct || 0) || (Number(r.order_flow_velocity || 0) * 100);
        const shown = score > 0 ? score.toFixed(1) : (fallback > 0 ? fallback.toFixed(0) : '0.0');
        const status = Number(r.valid) ? 'VALID' : (liveGate ? (r.trigger ? 'WATCHING' : 'SCANNING') : 'BLOCKED');
        return `<div class="pro-kv"><span>${e(r.sleeve)} · ${e(r.engine)}</span><b class="${Number(r.valid) ? 'pro-good' : 'pro-warn'}">${shown} · ${status}</b></div>`;
      }).join('')}</div>
    </div>`;
  }

  function sniperDetails(t) {
    const full = ((t.full_spectrum || {})[symbol()]) || {};
    const sniper = full.sniper || {};
    const cloud = ((STATE && STATE.symbols && STATE.symbols[symbol()]) || {}).plan || {};
    // Live plan first: the cached cloud corridor (25,044 vs a 25,385 tape) is
    // not allowed to masquerade as a live level.
    const livePlan = t.plan || {};
    const plan = Object.assign({}, cloud, livePlan);
    ['p10', 'p50', 'p90', 'median', 'watch_entry', 'stop_loss', 'target1', 'target2', 'p65']
      .forEach((k) => { if (livePlan[k] == null && t.chart_levels && t.chart_levels[k] != null) plan[k] = t.chart_levels[k]; });
    const checks = Array.isArray(sniper.checks) ? sniper.checks : [];
    const checkHtml = checks.length ? checks.map((c) => `<div class="pro-kv"><span>${e(c.label || c.name || c.key)}</span><b class="${c.ok ? 'pro-good' : 'pro-bad'}">${c.ok ? '✅ PASS' : '⏳ WAIT'}</b></div>`).join('') : ['HTF trend aligned', 'Liquidity sweep complete', 'SMC order block / FVG tagged', 'OBI absorption ≥ 0.72', 'Reversal candle confirmed'].map((x, i) => `<div class="pro-kv"><span>${i + 1}. ${x}</span><b class="${sniper.complete ? 'pro-good' : 'pro-warn'}">${sniper.complete ? '✅ PASS' : '⏳ WAIT'}</b></div>`).join('');
    return `<div class="pro-grid">
      <div class="pro-card"><h3>5-Point Sniper Checklist</h3>${checkHtml}<div class="pro-kv"><span>Checklist</span><b class="${sniper.complete ? 'pro-good' : 'pro-warn'}">${sniper.complete ? '5/5 READY' : 'WAITING FOR CONFLUENCE'}</b></div></div>
      <div class="pro-card"><h3>SMC Wait-Zone & Forecast Corridor</h3>
        <div class="pro-kv"><span>p10 floor</span><b>${n(plan.p10, 2)}</b></div>
        <div class="pro-kv"><span>Median trajectory</span><b>${n(plan.median, 2)}</b></div>
        <div class="pro-kv"><span>p90 ceiling</span><b>${n(plan.p90, 2)}</b></div>
        <div class="pro-kv"><span>Watch entry zone</span><b>${n(plan.watch_entry, 2)}</b></div>
        <div class="pro-kv"><span>Institutional SL</span><b class="pro-bad">${n(plan.stop_loss, 2)}</b></div>
      </div>
      <div class="pro-card"><h3>Greek Taylor Targets</h3>
        <div class="pro-kv"><span>T1 · p65</span><b class="pro-good">${n(plan.target1 || plan.p65, 2)}</b></div>
        <div class="pro-kv"><span>T2 · p90</span><b class="pro-info">${n(plan.target2 || plan.p90, 2)}</b></div>
        <div class="pro-kv"><span>Gear-5 runner</span><b>${e((t.option_chart || {}).strike_symbol || 'ARMED ON ENTRY')}</b></div>
        <div class="pro-kv"><span>Exit trigger</span><b>OBI 5L &lt; 0.72 · 1m CHoCH</b></div>
      </div>
      ${arbSummary(t)}
      ${scoreTable(t)}
    </div>`;
  }

  function scalpDetails(t) {
    const s = t.scalp_sleeve || {};
    const modes = t.scalper || {};
    const hud = t.hud || {};
    const wins = Number(s.wins || s.win_count || 0);
    const losses = Number(s.losses || s.loss_count || 0);
    const rate = wins + losses ? (wins / (wins + losses) * 100) : null;
    return `<div class="pro-grid">
      <div class="pro-card"><h3>Scalper Mode Controls</h3>
        <div class="pro-kv"><span>AUTO</span><b class="${s.mode === 'AUTO' || !s.mode ? 'pro-good' : ''}">${e(s.mode || 'AUTO')}</b></div>
        <div class="pro-kv"><span>PING-PONG</span><b>${Number(modes.ping_pong_active) ? 'ACTIVE' : 'STANDBY'}</b></div>
        <div class="pro-kv"><span>VELOCITY</span><b>${Number(modes.velocity_active) ? 'ACTIVE' : 'STANDBY'}</b></div>
        <div class="pro-kv"><span>Mutex</span><b>${e(s.mutex || s.state || 'FREE')}</b></div>
      </div>
      <div class="pro-card"><h3>House-Money Compounder</h3>
        <div class="pro-big ${Number(hud.house_money) < 0 ? 'pro-bad' : 'pro-good'}">${money(hud.house_money || s.house_money || 0)}</div>
        <div class="pro-score-track"><div class="pro-score-fill" style="width:${Math.max(0, Math.min(100, Number(hud.house_money_pct || s.house_money_pct || 0)))}%"></div></div>
        <p>Only realised house money is reinvested into the next scalp.</p>
        <div class="te">లాభపడిన డబ్బును మాత్రమే తదుపరి స్కాల్ప్‌లో పునఃవినియోగిస్తుంది.</div>
      </div>
      <div class="pro-card"><h3>CE / PE Scalp Statistics</h3>
        <div class="pro-kv"><span>CE scalps</span><b>${n(s.ce_scalps || 0)}</b></div>
        <div class="pro-kv"><span>PE scalps</span><b>${n(s.pe_scalps || 0)}</b></div>
        <div class="pro-kv"><span>Win rate</span><b class="${rate != null && rate >= 50 ? 'pro-good' : 'pro-warn'}">${rate == null ? '—' : rate.toFixed(0) + '%'}</b></div>
        <div class="pro-kv"><span>Realised</span><b>${money(s.realized_pnl_rs || 0)}</b></div>
      </div>
      <div class="pro-card"><h3>Zero-Conflict Routing</h3><p>Sleeve A can flip CE ↔ PE only after a reversal candle and a free mutex. It cannot block the ₹65K macro sleeve.</p><div class="te">మ్యూటెక్స్ ఖాళీగా ఉండి, రివర్సల్ క్యాండిల్ నిర్ధారణ అయినప్పుడు మాత్రమే CE ↔ PE మారుతుంది.</div></div>
    </div>`;
  }

  function brainMeter(t) {
    const o = t.model_oscillator || {};
    const bull = Number(o.bullish_upside_prob_pct || 0);
    const bear = Number(o.bearish_downside_prob_pct || 0);
    const border = !!(o.bullish_border_reached || o.bearish_border_reached);
    return `<div class="pro-card">
      <h3>Giant Bull / Bear Confirmation Border · 78%</h3>
      <div class="pro-grid three" style="gap:8px">
        <div><span class="pro-badge ${bull >= 78 ? 'ok' : ''}">BULLISH UPSIDE</span><div class="pro-big pro-good">${pct(bull)}</div></div>
        <div><span class="pro-badge">CHOP PRESSURE</span><div class="pro-big">${pct(o.chop_neutral_pressure_pct)}</div></div>
        <div><span class="pro-badge ${bear >= 78 ? 'no' : ''}">BEARISH DOWNSIDE</span><div class="pro-big pro-bad">${pct(bear)}</div></div>
      </div>
      <div class="pro-score-track" style="height:18px;margin-top:10px"><div class="pro-score-fill" style="width:${Math.max(bull, bear)}%;background:${bull >= bear ? 'linear-gradient(90deg,#0f766e,#34d399)' : 'linear-gradient(90deg,#881337,#fb7185)'}"></div></div>
      <div class="pro-kv"><span>Border state</span><b class="${border ? 'pro-good' : 'pro-warn'}">${e(o.border_status_te || (border ? '78% BORDER CONFIRMED' : 'WAITING FOR 78% CONFIRMATION'))}</b></div>
    </div>`;
  }

  function speedDetails(t) {
    const p = t.programmatic || {};
    const s = p.speed_telemetry || t.speed_telemetry || {};
    return `<div class="pro-grid three">
      <div class="pro-card"><h3>Ticks / second</h3><div class="pro-big pro-info">${n(s.ticks_per_sec, 1)}</div><p>V3 websocket ingestion rate</p></div>
      <div class="pro-card"><h3>Wire latency</h3><div class="pro-big pro-good">${n(s.exchange_to_server_latency_ms, 1)} ms</div><p>Exchange → sanitizer</p></div>
      <div class="pro-card"><h3>Model scan</h3><div class="pro-big pro-warn">${n(s.model_scan_latency_ms, 1)} ms</div><p>${n(s.decisions_per_sec_hz, 1)} Hz decision rate</p></div>
    </div>`;
  }

  function healthChecks(t) {
    const live = gate().live;
    const ap = t.autopilot || {};
    const rows = Array.isArray(ap.checks) ? ap.checks : [];
    return rows.length ? rows.map((c) => [
      c.label || c.key || '—',
      String(c.status || '').toUpperCase() === 'GREEN',
      c.detail || '',
      c.dot || '',
    ]) : [
      ['Upstox token', live, 'Minted by the 08:25 IST workflow', ''],
      ['Runner heartbeat', live, 'GitHub Actions keepalive 08:35–15:30', ''],
      ['Cloudflare edge', !!(t.edge_live || live), 'Public SSE tunnel', ''],
      ['Upstox V3 socket', Number((((t.programmatic || {}).speed_telemetry || {}).ticks_per_sec) || 0) > 0 || live, 'Market-data websocket', ''],
      ['512-bar history', Number((((t.spot || {}).candles_5m || []).length)) >= 512, 'Five-minute warm-up window', ''],
      ['Three KRONOS models', !!(t.model_oscillator && t.model_oscillator.bullish_upside_prob_pct != null), '102M / 25M / 4M loaded', ''],
    ];
  }

  function refreshHealthGate(t) {
    const title = $('healthGateTitle'), host = $('healthGateRows');
    if (!title || !host) return;
    const checks = healthChecks(t);
    const green = checks.filter((r) => r[1]).length;
    title.textContent = `Six-Point Health Gate · ${green}/${checks.length}`;
    host.innerHTML = checks.map((r) => `<div class="pro-kv"><span>${e(r[0])}<br><small style="color:#475569">${e(r[2])}</small></span><b class="${r[1] ? 'pro-good' : 'pro-bad'}">${r[1] ? '✅ READY' : '⛔ BLOCKED'}</b></div>`).join('');
  }

  function healthDetails(t) {
    const g = gate();
    const checks = healthChecks(t);
    const green = checks.filter((r) => r[1]).length;
    return `<div class="pro-grid"><div class="pro-card"><h3 id="healthGateTitle">Six-Point Health Gate · ${green}/${checks.length}</h3>
      <div id="healthGateRows">${checks.map((r) => `<div class="pro-kv"><span>${e(r[0])}<br><small style="color:#475569">${e(r[2])}</small></span><b class="${r[1] ? 'pro-good' : 'pro-bad'}">${r[1] ? '✅ READY' : '⛔ BLOCKED'}</b></div>`).join('')}</div>
    </div><div class="pro-card"><h3>Fail-Closed Contract</h3><p>If any required stream is stale, fixture or zero, the master arbitrator hard-blocks entries with <b>BLOCKED_BY_DATA_GATE</b>. No synthetic price can ever arm a trade.</p><div class="te">ఏదైనా డేటా పాతది, ఫిక్చర్ లేదా సున్నా అయితే ఆర్బిట్రేటర్ ఎంట్రీలను ఖచ్చితంగా నిరోధిస్తుంది. నకిలీ ధరతో ట్రేడ్ జరగదు.</div><div class="pro-kv"><span>Current gate</span><b class="${g.allowed ? 'pro-good' : 'pro-bad'}">${g.allowed ? 'PASS · VERIFIED LIVE' : e(g.reason)}</b></div></div></div>`;
  }

  function auditDetails(t) {
    const m = t.master_arbitrator || {};
    const candidates = candidateRows(t);
    const full = ((t.full_spectrum || {})[symbol()]) || {};
    const depth = full.depth || t.depth || {};
    const cov = full.coverage || {};
    const g = gate();
    return `<div class="pro-grid"><div class="pro-card"><h3>Zero-Dummy Certification</h3>
      <div class="pro-flow"><span>Upstox V3 Tick</span><i>➔</i><span>&lt;0.5ms Sanitizer</span><i>➔</i><span>102M / 25M / 4M</span><i>➔</i><span>SMC + 5 Alpha</span><i>➔</i><span>Master Arbitrator</span><i>➔</i><span>₹35K + ₹65K + Gear-5</span><i>➔</i><span>50/50 UI</span></div>
      <div class="pro-kv"><span>Published candidates</span><b>${candidates.length}</b></div>
      <div class="pro-kv"><span>Selected engine</span><b>${e(selectedCandidate(t).engine || '—')}</b></div>
      <div class="pro-kv"><span>Feed gate</span><b class="${g.allowed ? 'pro-good' : 'pro-bad'}">${g.allowed ? 'OPEN · VERIFIED LIVE' : 'BLOCKED'}</b></div>
      <div class="pro-kv"><span>Field coverage</span><b class="${Number(cov.valid || 0) >= Number(cov.total || 1) ? 'pro-good' : 'pro-warn'}">${cov.total ? `VALID ${cov.valid}/${cov.total} · PRESENT ${cov.present}/${cov.total}` : 'WAITING'}</b></div>
    </div><div class="pro-card"><h3>Input Streams</h3>
      <div class="pro-kv"><span>Spot OHLC + SMC</span><b>${t.spot ? '✅ PRESENT' : '⛔ MISSING'}</b></div>
      <div class="pro-kv"><span>Option chain / Greeks</span><b>${(t.option_chain && Object.keys(t.option_chain).length) || (full.greeks || {}).iv ? '✅ PRESENT' : '⛔ MISSING'}</b></div>
      <div class="pro-kv"><span>5-level depth / OBI</span><b class="${depth.obi_5 != null ? 'pro-good' : 'pro-bad'}">${depth.obi_5 != null ? `✅ PRESENT · OBI ${Number(depth.obi_5).toFixed(2)}` : '⛔ MISSING'}</b></div>
      <div class="pro-kv"><span>Parallel engines</span><b>${t.parallel_alpha ? '✅ PRESENT' : '⛔ MISSING'}</b></div>
      <div class="pro-kv"><span>Arbitrator gate</span><b>${m.data_gate ? '✅ EVALUATED' : '⛔ MISSING'}</b></div>
    </div></div>`;
  }

  function ledgerSpecial(key) {
    toggleStudio(false);
    const id = key === 'ledger' ? 'ledgerHudBtn' : 'journalQuickBtn';
    close();
    const btn = $(id) || (key === 'ledger' ? $('ledgerBtn') : null);
    if (btn) btn.click();
    else if (window.toast) window.toast('Ledger is still loading…');
  }

  function build(key, t) {
    if (key === 'sniper') return sniperDetails(t);
    if (key === 'scalp') return scalpDetails(t);
    if (key === 'brain') return brainMeter(t);
    if (key === 'speed') return speedDetails(t);
    if (key === 'ai') return '';
    if (key === 'health') return healthDetails(t);
    if (key === 'audit') return auditDetails(t);
    if (key === 'parallel') return `<div class="pro-card"><h3>Five Independent Quant Engines</h3><p>Parity discount, 3-second lead-lag, 5/5 heavyweight tsunami, coiled spring and index rotator scan simultaneously. The arbitrator ranks only validated outputs.</p><div class="te">ఐదు క్వాంట్ ఇంజిన్‌లు ఒకేసారి పరిశీలిస్తాయి. ధృవీకరించిన ఫలితాలను మాత్రమే ఆర్బిట్రేటర్ ర్యాంక్ చేస్తుంది.</div></div>`;
    if (key === 'hero') return `<div class="pro-card"><h3>Expiry Gamma Blast</h3><p>HeroScore ranks ATM–1 OTM strikes in the ₹8–₹32 premium band. AUTO arms only when trapped-writer fuel and 2× convexity are both verified.</p><div class="te">ATM–1 OTM స్ట్రైక్‌లలో Γ కాన్వెక్సిటీ ధృవీకరణ జరిగితేనే AUTO ఎంట్రీ అవుతుంది.</div></div>`;
    return '';
  }

  function updateHeader(t) {
    t = t || {};
    const block = (STATE && STATE.symbols) || {};
    const idx = t.indices || {};
    const bank = idx.BANKNIFTY || block.BANKNIFTY || {};
    const nifty = idx.NIFTY || block.NIFTY || {};
    const sensex = idx.SENSEX || block.SENSEX || {};
    const liveSpot = t.spot ? (t.spot.display != null ? t.spot.display : t.spot.ltp) : null;
    const niftyLtp = nifty.ltp != null ? nifty.ltp
      : (symbol() === 'NIFTY' && liveSpot != null ? liveSpot : block.NIFTY && block.NIFTY.spot);
    if ($('bigSpot') && niftyLtp != null) $('bigSpot').textContent = n(niftyLtp, 2);
    const bankLtp = bank.ltp != null ? bank.ltp
      : (symbol() === 'BANKNIFTY' && liveSpot != null ? liveSpot : block.BANKNIFTY && block.BANKNIFTY.spot);
    if ($('proBankLtp')) $('proBankLtp').textContent = bankLtp == null ? '—' : n(bankLtp, 2);
    if ($('proBankDelta')) {
      const ch = Number(bank.change_pct != null ? bank.change_pct : bank.chg_pct);
      const el = $('proBankDelta');
      el.textContent = Number.isFinite(ch) ? `${ch >= 0 ? '+' : ''}${ch.toFixed(2)}%` : '—';
      el.className = Number.isFinite(ch) ? (ch >= 0 ? 'up' : 'down') : '';
    }
    // SENSEX trades on BSE, so it has its own ticker and its own live spot.
    const sensexLtp = sensex.ltp != null ? sensex.ltp
      : (symbol() === 'SENSEX' && liveSpot != null ? liveSpot : block.SENSEX && block.SENSEX.spot);
    if ($('proSensexLtp')) $('proSensexLtp').textContent = sensexLtp == null ? '—' : n(sensexLtp, 2);
    if ($('proSensexDelta')) {
      const sch = Number(sensex.change_pct != null ? sensex.change_pct : sensex.chg_pct);
      const sel = $('proSensexDelta');
      sel.textContent = Number.isFinite(sch) ? `${sch >= 0 ? '+' : ''}${sch.toFixed(2)}%` : '—';
      sel.className = Number.isFinite(sch) ? (sch >= 0 ? 'up' : 'down') : '';
    }
    const niftyCh = Number(nifty.change_pct != null ? nifty.change_pct
      : (t.spot && t.spot.change_pct != null ? t.spot.change_pct : (block.NIFTY && block.NIFTY.change_pct)));
    const nd = $('bigSpotDelta');
    if (nd && Number.isFinite(niftyCh)) {
      nd.textContent = `${niftyCh >= 0 ? '+' : ''}${niftyCh.toFixed(2)}%`;
      nd.className = niftyCh >= 0 ? 'good' : 'bad';
    }
    const getText = (id, fallback) => { const el = $(id); return el && el.textContent ? el.textContent : fallback; };
    updateLevels(t);
    updateModalStats(t);
    const eod = t.eod_pnl || {};
    const scalpTotal = eod.scalp_35k_total != null ? Number(eod.scalp_35k_total) : Number((t.scalp_sleeve || {}).realized_pnl_rs || 0);
    const sniperTotal = eod.sniper_65k_total != null ? Number(eod.sniper_65k_total) : Number((t.sniper_sleeve || {}).realized_pnl_rs || 0);
    // One accounting identity, one source: Grand Total = Scalp + Sniper.
    // Never read the stale DOM text here; it kept yesterday's -405 / +439 mix
    // alive while the EOD reconciler had already published today's numbers.
    const grandTotal = Math.round((scalpTotal + sniperTotal) * 100) / 100;
    const vaultLocked = eod.vault_locked_inr != null ? eod.vault_locked_inr : ((t.hud || {}).profit_vault || 0);
    if ($('proScalpPnl')) $('proScalpPnl').textContent = money(scalpTotal);
    if ($('proSniperPnl')) $('proSniperPnl').textContent = money(sniperTotal);
    if ($('proTotalPnl')) $('proTotalPnl').textContent = money(grandTotal);
    if ($('proVaultState')) $('proVaultState').textContent = 'VAULT ' + money(vaultLocked);
    if ($('proSniperState')) $('proSniperState').textContent = getText('sniperProfitState', 'T1/T2 · WAITING');
    if ($('proScalpState')) $('proScalpState').textContent = ((t.scalp_sleeve || {}).state || getText('scalpProfitTicker', 'WAITING')).slice(0, 42);
    const activeTrade = ((t.trade || {})[symbol()]) || t.active_trade || {};
    const quorumRoot = t.quorum || {};
    const quorumNow = quorumRoot[symbol()] || quorumRoot || {};
    const triggerLabel = activeTrade.trigger_label || quorumNow.trigger_label || t.trigger_badge || 'WAITING FOR 2-OF-3 OR 78% SINGLE + VWAP';
    const plan = activeTrade.asymmetric_plan || {};
    const risk = Number(plan.risk_points || 0);
    const entryPx = Number(plan.entry_price || activeTrade.entry_price || 0);
    const t1Px = Number(plan.t1_price || activeTrade.target_1 || 0);
    const t2Px = Number(plan.t2_price || activeTrade.target_2_p90 || 0);
    const riskPct = Number(plan.risk_pct || 0);
    const rrText = risk > 0
      ? `🛡️ SL -₹${risk.toFixed(2)} (${riskPct.toFixed(1)}%) → T1 +₹${Math.max(0, t1Px - entryPx).toFixed(2)} / T2 +₹${Math.max(0, t2Px - entryPx).toFixed(2)} / 30% UNCAPPED`
      : 'SMALL SL → T1 / T2 / UNCAPPED 30%';
    if ($('engineTrigger')) { $('engineTrigger').textContent = triggerLabel; $('engineTrigger').title = triggerLabel; }
    if ($('engineRR')) { $('engineRR').textContent = rrText; $('engineRR').title = rrText; }
    const won = Number(eod.trades_won || 0);
    const totalTrades = Number(eod.trades_total || 0);
    const winRate = Number(eod.win_rate_pct || 0);
    const eodTotal = $('proEodTotal');
    const eodVault = $('proEodVault');
    const eodWins = $('proEodWins');
    const eodRate = $('proEodWinRate');
    if (eodTotal) { eodTotal.textContent = money(grandTotal); eodTotal.className = Number(grandTotal) >= 0 ? 'good' : 'bad'; }
    if (eodVault) eodVault.textContent = money(vaultLocked);
    if (eodWins) eodWins.textContent = `${won} / ${totalTrades}`;
    if (eodRate) eodRate.textContent = `${winRate.toFixed(1)}%`;

    const call = t.chart_call || {};
    const callout = $('proAiCallout');
    if (callout) {
      const full = call.text || '🟡 KRONOS AI: WAITING FOR LIVE 3-MODEL FUSION';
      const dir = String(call.direction || '').toLowerCase();
      const short = dir === 'bull' ? '🟢 BULLISH' : dir === 'bear' ? '🔴 BEARISH' : '🟡 SIDEWAYS';
      callout.textContent = full.length > 30 ? `${short}${call.range ? ' · ' + call.range : ' · WAIT'}` : full;
      callout.title = full;
      callout.className = 'dock-model ' + (dir === 'bull' ? 'bull' : dir === 'bear' ? 'bear' : 'chop');
    }
    const oc = t.option_chart || {};
    const set = (id, v) => { const el = $(id); if (el) el.textContent = v == null || v === '' ? '—' : v; };
    set('proOptLtp', oc.ltp == null ? null : '₹' + n(oc.ltp, 2));
    set('proOptDelta', oc.delta == null ? null : Number(oc.delta).toFixed(2));
    set('proOptGamma', oc.gamma == null ? null : Number(oc.gamma).toFixed(4));
    set('proOptIv', oc.iv == null ? null : Number(oc.iv).toFixed(2) + '%');
    set('proOptObi', oc.obi_5 == null ? null : Number(oc.obi_5).toFixed(2));

    const g = gate();
    const checks = [
      !!(t.spot && !t.stale), !!(t.option && t.option.ltp), !!(t.option_chain && Object.keys(t.option_chain).length),
      !!(t.programmatic && t.programmatic.speed_telemetry), !!(t.model_oscillator), g.live,
    ].filter(Boolean).length;
    const pill = $('proConnPill');
    const readyCount = Number(t.autopilot_green || 0);
    const online = g.live && (readyCount >= 6 || checks >= 6);
    if (pill) {
      const direct = !!(LIVE.edge && LIVE.edge.open && edgeBase());
      pill.className = 'pro-conn ' + (direct || online ? 'online' : 'offline');
      pill.textContent = direct
        ? edgeBadgeText()
        : online ? '🟢 6/6 LIVE CONNECTED' : `🔴 ${checks}/6 STALE / OFFLINE`;
    }
    const feed = $('proSideFeed');
    if (feed) feed.textContent = online ? '● LIVE V3 · 6/6 READY · SANITIZER OK' : '● STALE / OFFLINE · ENTRIES BLOCKED';
    const ml = $('proModalLive');
    if (ml) ml.textContent = online ? '🟢 LIVE V3 · ZERO-DUMMY GATE PASS' : '🔴 BLOCKED_BY_DATA_GATE';
    updateEngineStrip(t);
    updateAiRange(t);

    const sym = symbol();
    document.querySelectorAll('[data-pro-index]').forEach((b) => b.classList.toggle('on', b.dataset.proIndex === sym));
    updateDots(t, g);
  }

  function updateAiRange(t) {
    const pill = $('aiRangePill');
    if (!pill) return;
    t = t || (typeof LIVE !== 'undefined' && LIVE.tick) || {};
    const call = t.chart_call || {};
    const p10 = Number(call.p10), p90 = Number(call.p90);
    const spot = Number(t.spot && (t.spot.display != null ? t.spot.display : t.spot.ltp));
    if (!(p10 > 0 && p90 > 0 && spot > 0) || Math.max(Math.abs(spot - p10), Math.abs(spot - p90)) > spot * 0.025) {
      pill.hidden = true;
      return;
    }
    pill.hidden = false;
    pill.textContent = `🎯 Live AI Range: ${n(Math.min(p10, p90), 0)} – ${n(Math.max(p10, p90), 0)}`;
  }

  function updateEngineStrip(t) {
    t = t || (typeof LIVE !== 'undefined' && LIVE.tick) || {};
    const opt = t.option || {};
    const sleeve = t.scalp_sleeve || {};
    const stats = sleeve.scalp_stats || {};
    const spread = opt.spread != null ? Number(opt.spread) : (Number(opt.ask) - Number(opt.bid));
    const rows = candidateRows(t);
    const edgeRow = rows.find((r) => String(r.sleeve).indexOf('A') >= 0) || rows[0] || {};
    const edge = edgeRow.edge_score != null ? Number(edgeRow.edge_score).toFixed(0) : '—';
    const optSymbol = opt.strike_symbol || `${symbol()} ATM`;
    const state = stats.engine_state || (sleeve.scalp_active ? 'AUTO_SCALPING' : 'SCANNING');
    const scalpText = `🟢 స్కానింగ్ ${state} · ${optSymbol} @ ₹${n(opt.ltp, 2)} · Spread ₹${n(spread, 2)} ${spread <= 1.0 ? '✅' : '⚠️'} · Edge ${edge}/72`;
    const call = t.chart_call || {};
    const p10 = call.p10 != null ? n(call.p10, 0) : '—';
    const p90 = call.p90 != null ? n(call.p90, 0) : '—';
    const bull = Number((t.model_oscillator || {}).bullish_upside_prob_pct || 0);
    const sniperText = `🎯 వాచింగ్ SMC ${p10}–${p90} · Upside ${bull.toFixed(0)}% / Need 78%`;
    const a = $('engineScalp'), b = $('engineSniper');
    if (a) a.textContent = scalpText;
    if (b) b.textContent = sniperText;
  }

  function updateModalStats(t) {
    const s = selectedCandidate(t);
    const g = gate();
    const edge = $('proModalEdge'), gateEl = $('proModalGate'), sleeve = $('proModalSleeve');
    if (edge) {
      const bull = Number((t.model_oscillator || {}).bullish_upside_prob_pct || 0);
      edge.textContent = s.edge_score != null ? Number(s.edge_score).toFixed(1)
        : (bull > 0 ? String(Math.round(Math.max(bull, 100 - bull))) : '—');
    }
    if (gateEl) {
      gateEl.textContent = g.allowed ? 'VERIFIED LIVE' : 'BLOCKED';
      gateEl.className = g.allowed ? 'ok' : 'no';
    }
    if (sleeve) sleeve.textContent = s.sleeve === 'sleeve_a' || s.sleeve === 'A ₹35K' ? '₹35K SCALP'
      : s.sleeve === 'sleeve_b' || s.sleeve === 'B ₹65K' ? '₹65K MACRO'
      : (g.live ? 'SCANNING LIVE' : 'STANDBY');
  }

  function updateDots(t, g) {
    const set = (key, cls) => {
      const dot = document.querySelector(`[data-stat="${key}"]`);
      if (dot) dot.className = 'dot ' + cls;
    };
    if (!g.live) {
      ['sniper', 'scalp', 'parallel', 'hero', 'brain', 'speed'].forEach((k) => set(k, 'blocked'));
      set('health', 'blocked');
      ['audit', 'ledger', 'journal'].forEach((k) => set(k, 'active'));
      return;
    }
    if (Number(t.autopilot_green || 0) >= 6 || g.allowed) {
      ['sniper', 'scalp', 'parallel', 'hero', 'brain', 'speed', 'health',
       'audit', 'ledger', 'journal'].forEach((k) => set(k, 'active'));
      return;
    }
    const a = t.master_arbitrator || {};
    const s = selectedCandidate(t);
    const tradeOpen = String(((t.active_trade || {}).status) || '').toUpperCase() === 'OPEN';
    set('sniper', s.edge_score != null || tradeOpen ? 'active' : 'waiting');
    set('scalp', Number((t.scalp_sleeve || {}).open_qty || 0) > 0 ? 'active' : 'waiting');
    set('parallel', Number(((t.parallel_alpha || {}).active_count) || 0) > 0 ? 'active' : 'waiting');
    set('hero', Number(((t.hero || {}).trades_today) || 0) > 0 ? 'active' : 'waiting');
    set('brain', a.data_gate ? 'active' : 'waiting');
    set('speed', Number((((t.programmatic || {}).speed_telemetry || {}).ticks_per_sec) || 0) > 0 ? 'active' : 'waiting');
    set('health', (a.data_gate || {}).allowed ? 'active' : 'waiting');
    set('audit', 'active');
    set('ledger', 'active');
    set('journal', 'active');
  }

  function flushPaint() {
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    if (paintTimer) { clearTimeout(paintTimer); paintTimer = 0; }
    const tick = pending;
    try { updateHeader(tick); } catch (err) { console.warn('KRONOS pro header paint failed', err); }
    drawSpot(); drawOption();
    if (active) {
      const live = $('proModalLive');
      if (live && tick) {
        const g = gate();
        live.textContent = g.live ? '🟢 LIVE V3 · ZERO-DUMMY GATE PASS' : '🔴 BLOCKED_BY_DATA_GATE';
      }
      if (active === 'health') {
        try { refreshHealthGate(tick); } catch (err) { console.warn('KRONOS health refresh failed', err); }
      }
    }
  }

  function paint(t) {
    pending = t || pending;
    if (raf || paintTimer) return;
    raf = requestAnimationFrame(flushPaint);
    /* Visible tabs paint in the next frame; hidden tabs still refresh at 8 Hz. */
    paintTimer = setTimeout(flushPaint, 120);
  }

  function refreshMounted(key) {
    const t = pending || {};
    try {
      if (key === 'sniper' || key === 'audit') window.renderFullSpectrum && window.renderFullSpectrum();
      if (key === 'sniper') window.renderSniper && window.renderSniper();
      if (key === 'scalp') window.renderScalper && window.renderScalper();
      if (key === 'parallel') window.paintParallelRadar && window.paintParallelRadar();
      if (key === 'hero') window.renderHero && window.renderHero();
      if (key === 'brain' || key === 'speed' || key === 'audit' || key === 'ai') window.paintXray && window.paintXray(t);
    } catch (err) { console.warn('KRONOS modal refresh failed', err); }
  }

  function open(key) {
    if (!META[key]) return;
    if (key === 'ledger' || key === 'journal') { ledgerSpecial(key); return; }
    toggleStudio(false);
    if (active) close(false);
    active = key;
    pending = (typeof LIVE !== 'undefined' && LIVE.tick) ? LIVE.tick : pending;
    const meta = META[key];
    $('proModalCat').textContent = meta[0];
    $('proModalTitle').textContent = meta[1];
    $('proModalSub').textContent = meta[2];
    body.innerHTML = build(key, pending || {});
    body.scrollTop = 0;
    updateModalStats(pending || {});
    if (key === 'brain') mountXray(['#xray .td-zone-osc', '#xray .td-zone-models']);
    else if (key === 'speed') mountXray(['#xray .td-zone-speed', '#xray .td-zone-log']);
    else if (key === 'ai') mountXray(['#xray .td-zone-speed', '#xray .td-zone-osc', '#xray .td-zone-models', '#xray .td-zone-log']);
    else (NODES[key] || []).forEach((id) => mountNode($(id)));
    modal.hidden = false;
    document.body.classList.add('pro-modal-open');
    document.querySelectorAll('.pro-nav-item').forEach((b) => b.classList.toggle('active', b.dataset.proModal === key));
    requestAnimationFrame(() => refreshMounted(key));
    closeSidebar();
  }

  function close(clearActive = true) {
    if (!modal) return;
    unmount();
    modal.hidden = true;
    body.innerHTML = '';
    document.body.classList.remove('pro-modal-open');
    document.querySelectorAll('.pro-nav-item').forEach((b) => b.classList.remove('active'));
    if (clearActive) active = null;
  }

  function closeSidebar() {
    const side = $('proSidebar');
    if (side) side.classList.remove('open');
    const scrim = $('proSidebarScrim');
    if (scrim) scrim.classList.remove('show');
  }

  function toggleSidebar() {
    const side = $('proSidebar');
    if (!side) return;
    const on = !side.classList.contains('open');
    side.classList.toggle('open', on);
    const scrim = $('proSidebarScrim');
    if (scrim) scrim.classList.toggle('show', on);
  }

  document.querySelectorAll('[data-pro-modal]').forEach((btn) => {
    btn.addEventListener('click', (ev) => {
      ev.preventDefault();
      open(btn.dataset.proModal);
    });
  });
  const closeBtn = $('proModalClose');
  if (closeBtn) closeBtn.addEventListener('click', () => close());
  if (modal) modal.addEventListener('click', (ev) => { if (ev.target === modal) close(); });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      const studio = $('proChartStudio');
      if (studio && !studio.hidden) toggleStudio(false);
      else if (modal && !modal.hidden) close();
      else closeSidebar();
    }
  });
  const menu = $('menuBtn');
  if (menu) menu.addEventListener('click', toggleSidebar);
  const sideClose = $('proSidebarClose');
  if (sideClose) sideClose.addEventListener('click', closeSidebar);
  const scrim = $('proSidebarScrim');
  if (scrim) scrim.addEventListener('click', closeSidebar);
  document.querySelectorAll('[data-pro-index]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = document.querySelector(`.tab[data-sym="${btn.dataset.proIndex}"]`);
      if (target) target.click();
      else {
        // NIFTY 50 / BANKNIFTY / SENSEX all share the same selector contract.
        try { SYMBOL = btn.dataset.proIndex; } catch (_) { /* no-op */ }
      }
      document.querySelectorAll('[data-pro-index]').forEach((b) => b.classList.toggle('on', b === btn));
    });
  });
  window.addEventListener('resize', () => { flushPaint(); paint(pending); });

  function drawCandleContract(chart, series, overlayId, visuals) {
    if (!chart || !series) return;
    const canvas = $(overlayId);
    if (!canvas) return;
    const w = canvas.clientWidth || canvas.parentElement.clientWidth;
    const h = canvas.clientHeight || canvas.parentElement.clientHeight;
    if (w < 30 || h < 30) return;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr); canvas.height = Math.floor(h * dpr);
      canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!visuals || !Array.isArray(visuals.candles)) return;
    const shown = new Set(((chart.__data || []).slice(-260)).map((r) => Number(r.time)));
    const rows = visuals.candles.filter((r) => !shown.size || shown.has(Number(r.time))).slice(-180);
    if (!rows.length) return;
    let spacing = 7;
    try { spacing = Math.max(2, Math.min(11, chart.timeScale().options().barSpacing || 7)); } catch (_) { /* default */ }
    const body = Math.max(1.5, spacing * 0.58);
    rows.forEach((r) => {
      let x = null;
      try { x = chart.timeScale().timeToCoordinate(r.time); } catch (_) { x = null; }
      if (x == null || x < -10 || x > w + 10) return;
      const yH = series.priceToCoordinate(r.high), yL = series.priceToCoordinate(r.low);
      const yO = series.priceToCoordinate(r.open), yC = series.priceToCoordinate(r.close);
      if ([yH, yL, yO, yC].some((v) => v == null)) return;
      const isBull = Number(r.close) >= Number(r.open);
      const isRev = !!r.is_reversal && STYLE.reversal;
      /* Filled mode delegates normal bodies to Lightweight Charts; only the
         reversal candle needs the glow/marker overlay, so nothing is painted twice. */
      if (!STYLE.hollow && !isRev) return;
      const color = isRev ? (isBull ? STYLE.bullRev : STYLE.bearRev) : (isBull ? STYLE.bull : STYLE.bear);
      ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.beginPath();
      ctx.moveTo(x, yH); ctx.lineTo(x, yL); ctx.stroke();
      const top = Math.min(yO, yC), height = Math.max(1.2, Math.abs(yC - yO));
      if (STYLE.hollow) {
        ctx.fillStyle = '#070c13'; ctx.fillRect(x - body / 2, top, body, height);
        ctx.strokeStyle = color; ctx.lineWidth = 1.2;
        ctx.strokeRect(x - body / 2, top, body, height);
      } else {
        ctx.fillStyle = color; ctx.fillRect(x - body / 2, top, body, height);
      }
      if (isRev) {
        ctx.save(); ctx.shadowColor = color; ctx.shadowBlur = 13;
        ctx.fillStyle = STYLE.hollow ? 'rgba(7,12,19,.55)' : color;
        ctx.fillRect(x - body / 2, top, body, height);
        ctx.strokeStyle = color; ctx.lineWidth = 1.6;
        ctx.strokeRect(x - body / 2, top, body, height); ctx.restore();
        const y = r.reversal === 'BULL' ? yL + 8 : yH - 8;
        ctx.fillStyle = color; ctx.font = '700 8px "JetBrains Mono",monospace';
        ctx.textAlign = 'center';
        ctx.fillText(r.reversal === 'BULL' ? '▲ BUY CE' : '▼ EXIT / PE', x, y);
      }
    });
  }

  /* ------------------------------------------------------------------ *
   * LIVE CHART LAYERS
   * Session volume profile, demand/supply zones and the 12 projected
   * KRONOS candles.  Every number is read from the live feed
   * (/api/chart-intelligence and live-ticks model_projection); when the
   * feed is absent nothing is painted, so the chart cannot show fake data.
   * ------------------------------------------------------------------ */
  const INTEL = { symbol: '', data: null, at: 0, loading: false };
  const TELUGU = { text: '', el: null };
  const numOf = (v) => { const x = Number(v); return Number.isFinite(x) ? x : null; };
  const liveTick = () => { try { return (typeof LIVE !== 'undefined' && LIVE.tick) || null; } catch (_) { return null; } };

  function chartIntel() {
    let sym = 'NIFTY';
    try { sym = symbol(); } catch (_) { /* default */ }
    if (INTEL.symbol !== sym) { INTEL.symbol = sym; INTEL.data = null; INTEL.at = 0; }
    if (!INTEL.loading && Date.now() - INTEL.at > 1500) {
      INTEL.loading = true;
      fetch('/api/chart-intelligence?symbol=' + encodeURIComponent(sym), { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          const row = j && j.symbol === sym ? j : (j && j.symbols ? j.symbols[sym] : null);
          if (row) { INTEL.data = row; INTEL.at = Date.now(); drawSpot(); }
        })
        .catch(() => { INTEL.at = Date.now(); })
        .finally(() => { INTEL.loading = false; });
    }
    return INTEL.data;
  }

  function yOf(series, price) {
    try { const y = series.priceToCoordinate(Number(price)); return y == null ? null : y; } catch (_) { return null; }
  }

  /* High-volume nodes (acceptance) become demand/supply; a node is a run of
     contiguous bins at >=1.35x the session mean.  Nothing is invented: the
     zones are the profile's own bars. */
  function flowZones(intel) {
    const bins = (intel && intel.profile_bins) || [];
    const spot = numOf(intel && intel.spot);
    if (!bins.length || spot == null) return { demand: [], supply: [] };
    const vols = bins.map((b) => Number(b.total_vol) || 0);
    const mean = vols.reduce((a, b) => a + b, 0) / vols.length;
    if (!(mean > 0)) return { demand: [], supply: [] };
    const bar = Number(intel.bin_size) || 0;
    const step = bar > 0 ? bar : Math.abs(Number(bins[0].price) || 1) * 0.002;
    const groups = [];
    let run = null;
    bins.forEach((b) => {
      const v = Number(b.total_vol) || 0;
      const price = Number(b.price);
      if (!Number.isFinite(price) || v < mean * 1.35) { run = null; return; }
      if (run && Math.abs(price - run.high) <= step * 1.6) {
        run.high = Math.max(run.high, price);
        run.vol += v;
        run.bins += 1;
      } else {
        run = { low: price, high: price, vol: v, bins: 1 };
        groups.push(run);
      }
    });
    const zones = groups.map((g) => {
      const mid = (g.low + g.high) / 2;
      return {
        low: g.low, high: g.high, mid,
        side: mid < spot ? 'demand' : 'supply',
        multiple: (g.vol / g.bins) / mean,
      };
    });
    const pick = (side) => zones.filter((z) => z.side === side)
      .sort((a, b) => b.multiple - a.multiple).slice(0, 2)
      .sort((a, b) => b.mid - a.mid);
    return { demand: pick('demand'), supply: pick('supply') };
  }

  function tag(ctx, text, x, y, color, alignRight) {
    ctx.save();
    ctx.font = '700 9px "JetBrains Mono",monospace';
    const tw = ctx.measureText(text).width + 8;
    const tx = alignRight ? x - tw : x;
    ctx.fillStyle = 'rgba(255,255,255,.94)';
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(tx, y - 8, tw, 15, 3); else ctx.rect(tx, y - 8, tw, 15);
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = color;
    ctx.textAlign = 'left';
    ctx.fillText(text, tx + 4, y + 3);
    ctx.restore();
  }

  function drawVolumeProfile(ctx, series, intel, w, h) {
    const bins = (intel && intel.profile_bins) || [];
    if (!bins.length) return;
    const max = bins.reduce((m, b) => Math.max(m, Number(b.total_vol) || 0), 0);
    if (!(max > 0)) return;
    const maxW = Math.max(44, Math.min(168, w * 0.20));
    const val = numOf(intel.val), vah = numOf(intel.vah), poc = numOf(intel.poc);
    if (val != null && vah != null) {
      const y1 = yOf(series, val), y2 = yOf(series, vah);
      if (y1 != null && y2 != null) {
        ctx.fillStyle = 'rgba(14,116,144,.055)';
        ctx.fillRect(0, Math.min(y1, y2), w, Math.max(1, Math.abs(y2 - y1)));
      }
    }
    const bar = Number(intel.bin_size) || 0;
    bins.forEach((b, i) => {
      const y = yOf(series, b.price);
      if (y == null || y < -6 || y > h + 6) return;
      const nextPrice = bins[i + 1] ? Number(bins[i + 1].price) : Number(b.price) + (bar || 1);
      const yNext = yOf(series, nextPrice);
      const bh = Math.max(1.2, Math.abs((yNext == null ? y - 3 : yNext) - y) - 0.5);
      const total = Number(b.total_vol) || 0;
      const buy = Number(b.buy_vol) || 0;
      const bw = Math.max(1, (total / max) * maxW);
      ctx.fillStyle = 'rgba(225,29,72,.30)';
      ctx.fillRect(0, y - bh / 2, bw, bh);
      ctx.fillStyle = 'rgba(5,150,105,.55)';
      ctx.fillRect(0, y - bh / 2, Math.min(bw, (buy / max) * maxW), bh);
      if (b.is_poc) {
        ctx.fillStyle = 'rgba(245,158,11,.92)';
        ctx.fillRect(0, y - bh / 2, bw, bh);
      }
    });
    const lines = [
      ['POC', poc, 'rgba(245,158,11,.9)'],
      ['VAH', vah, 'rgba(14,116,144,.75)'],
      ['VAL', val, 'rgba(14,116,144,.75)'],
    ];
    lines.forEach(([label, price, color]) => {
      if (price == null) return;
      const y = yOf(series, price);
      if (y == null || y < 6 || y > h - 4) return;
      ctx.save();
      ctx.setLineDash(label === 'POC' ? [] : [5, 4]);
      ctx.strokeStyle = color; ctx.lineWidth = label === 'POC' ? 1.3 : 1;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(Math.max(maxW + 18, w * 0.34), y); ctx.stroke();
      ctx.restore();
      tag(ctx, label + ' ' + n(price, 2), maxW + 4, y, color, false);
    });
    ctx.fillStyle = 'rgba(15,23,42,.55)';
    ctx.font = '700 9px "JetBrains Mono",monospace';
    ctx.fillText('VOLUME PROFILE · SESSION', 4, 12);
  }

  function drawFlowZones(ctx, series, zones, w, h) {
    const all = [...(zones.supply || []), ...(zones.demand || [])];
    all.forEach((z) => {
      const y1 = yOf(series, z.low), y2 = yOf(series, z.high);
      if (y1 == null || y2 == null) return;
      const top = Math.min(y1, y2), bh = Math.max(2, Math.abs(y2 - y1));
      if (top > h || top + bh < 0) return;
      const demand = z.side === 'demand';
      ctx.fillStyle = demand ? 'rgba(5,150,105,.10)' : 'rgba(225,29,72,.10)';
      ctx.fillRect(0, top, w, bh);
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = demand ? 'rgba(5,150,105,.55)' : 'rgba(225,29,72,.55)';
      ctx.lineWidth = 1;
      ctx.strokeRect(0.5, top + 0.5, w - 1, bh - 1);
      ctx.restore();
      const label = (demand ? 'DEMAND ' : 'SUPPLY ') + n(z.low, 0) + '–' + n(z.high, 0) + ' · ' + z.multiple.toFixed(1) + 'x';
      tag(ctx, label, w - 6, top - 6 < 8 ? top + 10 : top - 6, demand ? '#059669' : '#e11d48', true);
    });
  }

  /* The 12 projected candles.  Live priority:
     1. server cone (per-step OHLC from the predictor's quantiles)
     2. cloud artifact median candles
     3. live 12-step median trajectory, whose wicks widen with the model's
        own p10..p90 spread (sqrt(k/H), the same propagation the cone uses). */
  function forecastCandles(block) {
    const f = (block && block.forecast) || {};
    const cone = f.spot && Array.isArray(f.spot.forecast_candles) ? f.spot.forecast_candles : (Array.isArray(f.forecast_candles) ? f.forecast_candles : null);
    if (cone && cone.length) {
      const rows = cone.slice(0, 12).map((r) => ({
        open: Number(r.open), high: Number(r.high), low: Number(r.low), close: Number(r.close),
      })).filter((r) => [r.open, r.high, r.low, r.close].every(Number.isFinite));
      if (rows.length) {
        return {
          rows,
          anchor: numOf(f.spot && f.spot.anchor_price),
          bullPct: numOf(f.spot && f.spot.probability_pct),
          up: numOf(f.spot && f.spot.paths_up), total: numOf(f.spot && f.spot.paths_total),
          source: 'cone',
        };
      }
    }
    const cloud = Array.isArray(f.median_candles) ? f.median_candles : null;
    if (cloud && cloud.length) {
      const rows = cloud.slice(0, 12).map((r) => ({
        open: Number(r.o != null ? r.o : r.open),
        high: Number(r.h != null ? r.h : r.high),
        low: Number(r.l != null ? r.l : r.low),
        close: Number(r.c != null ? r.c : r.close),
      })).filter((r) => [r.open, r.high, r.low, r.close].every(Number.isFinite));
      if (rows.length) return { rows, anchor: null, bullPct: null, up: null, total: null, source: 'cloud' };
    }
    const t = liveTick() || {};
    const mp = t.model_projection || {};
    const traj = (mp.median_trajectory || []).map(Number).filter(Number.isFinite);
    if (traj.length < 2) return null;
    const spot = numOf(t.spot && (t.spot.display != null ? t.spot.display : t.spot.ltp));
    const p10 = numOf(mp.p10), p50 = numOf(mp.p50), p90 = numOf(mp.p90);
    const shift = spot != null ? spot - traj[0] : 0;
    const vals = traj.map((v) => v + shift);
    const upBand = (p90 != null && p50 != null) ? Math.max(0, p90 - p50) : 0;
    const dnBand = (p10 != null && p50 != null) ? Math.max(0, p50 - p10) : 0;
    const nSteps = vals.length;
    const rows = vals.map((c, i) => {
      const o = i ? vals[i - 1] : (spot != null ? spot : vals[0]);
      const share = Math.sqrt((i + 1) / nSteps);
      return {
        open: o, close: c,
        high: Math.max(o, c) + upBand * share,
        low: Math.min(o, c) - dnBand * share,
      };
    });
    const pathsTotal = numOf(mp.paths_total);
    const pathsUp = numOf(mp.paths_bullish);
    return {
      rows,
      anchor: traj[0] + shift,
      bullPct: pathsTotal ? (pathsUp / pathsTotal) * 100 : null,
      up: pathsUp, total: pathsTotal,
      source: 'projection',
    };
  }

  function drawForecastCandles(ctx, chart, series, block, w, h) {
    const fc = forecastCandles(block);
    if (!fc || !fc.rows.length) return;
    const data = (chart && chart.__data) || [];
    const last = data[data.length - 1];
    if (!last) return;
    let x0 = null;
    try { x0 = chart.timeScale().timeToCoordinate(last.time); } catch (_) { x0 = null; }
    if (x0 == null || x0 < -20 || x0 > w) return;
    let spacing = 7;
    const prev = data[data.length - 2];
    if (prev) {
      try {
        const xp = chart.timeScale().timeToCoordinate(prev.time);
        if (xp != null) spacing = Math.max(2, x0 - xp);
      } catch (_) { /* keep default */ }
    }
    const gutter = 58;
    const right = Math.max(x0 + 24, w - gutter);
    const bay = right - (x0 + spacing);
    const rows = fc.rows;
    const step = Math.max(3, Math.min(spacing, bay / rows.length));
    // Re-anchor the path to the last real close so the bay starts where price is.
    const lastClose = Number(last.close);
    const shift = (fc.anchor != null && Number.isFinite(lastClose)) ? lastClose - fc.anchor : 0;
    const base = (typeof STYLE !== 'undefined' && STYLE) || { bull: '#10B981', bear: '#F43F5E' };
    ctx.save();
    ctx.fillStyle = 'rgba(99,102,241,.045)';
    ctx.fillRect(x0 + spacing * 0.6, 0, Math.max(0, right - x0), h);
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = 'rgba(15,23,42,.35)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x0 + spacing * 0.6, 14); ctx.lineTo(x0 + spacing * 0.6, h - 6); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(15,23,42,.55)';
    ctx.font = '800 8px "JetBrains Mono",monospace';
    ctx.fillText('NOW', x0 + spacing * 0.6 + 3, 20);
    const bodyW = Math.max(2.5, Math.min(11, step * 0.6));
    let prevCloseY = null;
    rows.forEach((row, i) => {
      const open = row.open + shift, close = row.close + shift;
      const high = row.high + shift, low = row.low + shift;
      const x = x0 + spacing + step * (i + 0.5);
      const yO = yOf(series, open), yC = yOf(series, close), yH = yOf(series, high), yLow = yOf(series, low);
      if ([yO, yC, yH, yLow].some((v) => v == null)) return;
      const bull = close >= open;
      const color = bull ? base.bull : base.bear;
      ctx.strokeStyle = color; ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(x, yH); ctx.lineTo(x, yLow); ctx.stroke();
      const top = Math.min(yO, yC), bh = Math.max(1.6, Math.abs(yC - yO));
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.78;
      ctx.fillRect(x - bodyW / 2, top, bodyW, bh);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = color; ctx.lineWidth = 1;
      ctx.strokeRect(x - bodyW / 2, top, bodyW, bh);
      prevCloseY = yC;
    });
    if (prevCloseY != null) {
      ctx.save();
      ctx.setLineDash([2, 3]);
      ctx.strokeStyle = 'rgba(99,102,241,.7)';
      ctx.beginPath(); ctx.moveTo(x0 + spacing, prevCloseY); ctx.lineTo(right, prevCloseY); ctx.stroke();
      ctx.restore();
      tag(ctx, 't+12 ' + n(rows[rows.length - 1].close + shift, 2), right, prevCloseY, '#4f46e5', true);
    }
    const dir = fc.bullPct == null ? '' : ' · ' + Math.round(fc.bullPct) + '% ↑';
    ctx.fillStyle = 'rgba(79,70,229,.85)';
    ctx.font = '800 9px "JetBrains Mono",monospace';
    ctx.fillText('🔮 KRONOS ' + rows.length + ' CANDLES · PROJECTED' + dir, x0 + spacing + 4, h - 8);
    ctx.restore();
  }

  function teluguLines(block) {
    const intel = INTEL.data;
    const t = liveTick() || {};
    const lines = [];
    if (intel && intel.poc != null) {
      const bins = intel.profile_bins || [];
      const buy = bins.reduce((a, b) => a + (Number(b.buy_vol) || 0), 0);
      const tot = bins.reduce((a, b) => a + (Number(b.total_vol) || 0), 0);
      const buyPct = tot > 0 ? Math.round((buy / tot) * 100) : null;
      lines.push('📊 ప్రొఫైల్ · POC ' + n(intel.poc, 0) + ' · VAH ' + n(intel.vah, 0) + ' · VAL ' + n(intel.val, 0)
        + (buyPct == null ? '' : ' · బైయర్స్ ' + buyPct + '%'));
    } else {
      lines.push('📊 ప్రొఫైల్ · డేటా రావడం లేదు (feed waiting)');
    }
    const z = flowZones(intel);
    const band = (rows, tagText) => rows.length
      ? tagText + ' ' + rows.map((r) => n(r.low, 0) + '–' + n(r.high, 0)).join(' · ')
      : tagText + ' —';
    lines.push('🟩 ' + band(z.demand, 'డిమాండ్') + '  |  🟥 ' + band(z.supply, 'సప్లై'));
    const fc = forecastCandles(block);
    if (fc) {
      const last = fc.rows[fc.rows.length - 1].close;
      const upCount = fc.rows.filter((r) => r.close >= r.open).length;
      lines.push('🔮 12 క్యాండిల్స్ · ' + upCount + '/' + fc.rows.length + ' పైకి'
        + (fc.bullPct == null ? '' : ' · ' + Math.round(fc.bullPct) + '% బుల్లిష్')
        + ' · t+12 ' + n(last, 2));
    } else {
      lines.push('🔮 12 క్యాండిల్స్ · మోడల్ ప్రొజెక్షన్ ఇంకా రాలేదు');
    }
    const g = gate();
    const plan = t.plan || {};
    if (g.allowed && plan.watch_entry) {
      lines.push('✅ గేట్ పాస్ · ప్లాన్: ఎంట్రీ ' + n(plan.watch_entry, 0) + ' · T1 ' + n(plan.target1, 0)
        + ' · SL ' + n(plan.stop_loss, 0));
    } else {
      lines.push('⏸ ఎంట్రీ లేదు · ' + (g.live ? 'కన్ఫర్మేషన్ కోసం వేచి ఉండండి' : 'లైవ్ డేటా గేట్ బ్లాక్'));
    }
    return lines;
  }

  function paintTelugu(block) {
    let el = TELUGU.el;
    if (!el) {
      const anchor = $('overlaySpot') && $('overlaySpot').closest('.pane');
      if (!anchor) return;
      el = document.createElement('div');
      el.id = 'krTeluguLive';
      el.setAttribute('aria-live', 'polite');
      el.style.cssText = 'margin:4px 6px 6px;padding:6px 9px;border-radius:8px;border:1px solid #dbe4f0;'
        + 'background:#f8fafc;color:#0f172a;font:600 11px/1.55 "Noto Sans Telugu","Inter",system-ui,sans-serif;'
        + 'display:flex;flex-direction:column;gap:2px;white-space:normal;pointer-events:none';
      const status = anchor.querySelector('.chart-statusbar');
      if (status && status.parentNode === anchor) anchor.insertBefore(el, status.nextSibling);
      else anchor.appendChild(el);
      TELUGU.el = el;
    }
    let text = '';
    try { text = teluguLines(block).join('\n'); } catch (err) { text = 'తెలుగు అప్‌డేట్ లోడ్ కాలేదు'; }
    if (text === TELUGU.text) return;
    TELUGU.text = text;
    el.textContent = '';
    text.split('\n').forEach((line) => {
      const row = document.createElement('span');
      row.textContent = line;
      el.appendChild(row);
    });
  }

  function paintSpotLayers(block) {
    if (!styleApplied) applyChartStyle();
    const t = liveTick() || pending || {};
    const cv = t.candle_visuals || {};
    const tf = (typeof TF !== 'undefined') ? TF : '5m';
    const v = (cv.spot_by_tf && cv.spot_by_tf[tf]) || cv.spot;
    if (typeof CHARTS === 'undefined' || !CHARTS.spot || typeof SERIES === 'undefined' || !SERIES.spot.candle) return;
    drawCandleContract(CHARTS.spot, SERIES.spot.candle, 'overlaySpot', v);
    const canvas = $('overlaySpot');
    if (!canvas) return;
    const w = canvas.clientWidth || (canvas.parentElement && canvas.parentElement.clientWidth) || 0;
    const h = canvas.clientHeight || (canvas.parentElement && canvas.parentElement.clientHeight) || 0;
    if (w < 60 || h < 60) return;
    const ctx = canvas.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const intel = chartIntel();
    if (intel) {
      drawVolumeProfile(ctx, SERIES.spot.candle, intel, w, h);
      drawFlowZones(ctx, SERIES.spot.candle, flowZones(intel), w, h);
    }
    drawForecastCandles(ctx, CHARTS.spot, SERIES.spot.candle, block, w, h);
  }

  function drawSpot(block) {
    try { paintSpotLayers(block); } catch (err) { console.warn('KRONOS live chart layers failed', err); }
    try { paintTelugu(block); } catch (err) { console.warn('KRONOS Telugu readout failed', err); }
  }

  function drawOption() {
    try {
      if (!styleApplied) applyChartStyle();
      const t = (typeof LIVE !== 'undefined' && LIVE.tick) || pending || {};
      const cv = t.candle_visuals || {};
      const tf = (typeof OPT_TF !== 'undefined') ? OPT_TF : '5m';
      const v = (cv.option_by_tf && cv.option_by_tf[tf]) || cv.option;
      if (typeof CHARTS !== 'undefined' && CHARTS.opt && typeof SERIES !== 'undefined') {
        drawCandleContract(CHARTS.opt, SERIES.opt.candle, 'overlayOpt', v);
      }
    } catch (err) { console.warn('KRONOS option-candle paint failed', err); }
  }

  window.kronosPro = {
    open,
    close,
    updateAiRange,
    drawSpot,
    drawOption,
    fitCharts,
    autoFollowOn,
    corridorOn,
    edgeApi,
    edgeBase,
    applyChartStyle,
    style: () => Object.assign({}, STYLE),
    openStudio: () => toggleStudio(true),
    closeStudio: () => toggleStudio(false),
    shouldRender: (group) => {
      if (!active) return false;
      if (group === 'full') return active === 'sniper' || active === 'audit' || active === 'health';
      if (group === 'brain') return active === 'brain' || active === 'speed' || active === 'audit';
      if (group === 'ai') return active === 'ai';
      return active === group;
    },
    isOpen,
  };
  function bindTestPaper() {
    const btn = $('testPaperBtn');
    if (!btn) return;
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const r = await fetch(edgeApi('/api/paper/test-order'), {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ symbol: symbol() }),
        });
        const j = await r.json();
        if (!j.ok) throw new Error(j.reason || 'test order rejected');
        if (window.toast) window.toast('⚡ Paper test order queued — fills on the next live tick');
      } catch (err) {
        if (window.toast) window.toast('Test paper order failed: ' + err.message);
      } finally {
        setTimeout(() => { btn.disabled = false; }, 1800);
      }
    });
  }

  window.kronosProTick = paint;
  bindChartStudio();
  bindTestPaper();
  applyChartStyle();
  const eodJournalBtn = $('proEodJournalBtn');
  if (eodJournalBtn) eodJournalBtn.addEventListener('click', () => {
    const btn = $('journalQuickBtn');
    if (btn) btn.click();
    else if (window.toast) window.toast('8K journal is still loading…');
  });
  if (typeof LIVE !== 'undefined' && LIVE.tick) paint(LIVE.tick);
  paint(null);
  setTimeout(() => paint((typeof LIVE !== 'undefined' && LIVE.tick) ? LIVE.tick : null), 600);
})();
