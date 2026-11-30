/* QTI Lab — IPO Intraday Replay & Volume Flow Widget v1.0
 * Pure Vanilla JS + HTML5 Canvas (High-DPR Retina, Zero External Dependencies)
 * Data Contract: prompts/ipo_intraday_replay_master_prompt.md (Section 2)
 */
(function (global) {
  "use strict";

  var DEFAULT_INDEX_URL = "/data/ipo_intraday_index.json";
  var BASE_DURATION_MS = 8000; // ~8 seconds at 1x for full 5m (78 bars) or 1m open60
  var SPEEDS = [1, 2, 4];

  var indexCache = {}; // url -> Promise<object|null>
  var payloadCache = {}; // url -> Promise<object|null>
  var activeInstances = new Set();

  var SHAPE_LABELS = {
    BEAR_FADE: "시초 고점 후 음봉 밀림",
    BULL_RALLY: "장중 저점 다진 뒤 강세 마감",
    BULL_TREND: "개장 후 추세적 상승",
    V_REBOUND: "초반 급락 후 V자 반등",
    SPIKE_FADE: "장중 급등 후 윗꼬리 반납",
    FLAT_RANGE: "공모가 부근 박스권 횡보",
    GAP_DOWN_FADE: "공모가 하회 출발 후 약세",
    TOP_WICK: "장중 고점 후 윗꼬리 출회"
  };

  /* ── Formatting Helpers ── */
  function fmtNum(n) {
    if (n === null || n === undefined || !isFinite(n)) return "—";
    return Math.round(Number(n)).toLocaleString("ko-KR");
  }

  function fmtKrw(n) {
    if (n === null || n === undefined || !isFinite(n)) return "—";
    return Math.round(Number(n)).toLocaleString("ko-KR") + "원";
  }

  function fmtPct(n, digits) {
    if (n === null || n === undefined || !isFinite(n)) return "—";
    var d = typeof digits === "number" ? digits : 1;
    var val = Number(n);
    var sign = val > 0 ? "+" : "";
    return sign + val.toFixed(d) + "%";
  }

  function fmtVolCompact(v) {
    if (v === null || v === undefined || !isFinite(v)) return "—";
    var n = Number(v);
    if (n >= 100000000) return (n / 100000000).toFixed(2) + "억주";
    if (n >= 10000) return (n / 10000).toFixed(1) + "만주";
    return Math.round(n).toLocaleString("ko-KR") + "주";
  }

  function fmtVolAxis(v) {
    if (!isFinite(v) || v <= 0) return "0";
    if (v >= 1000000) return (v / 1000000).toFixed(1) + "M";
    if (v >= 10000) return Math.round(v / 10000) + "만";
    if (v >= 1000) return (v / 1000).toFixed(0) + "k";
    return String(Math.round(v));
  }

  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  function easeOutCubic(t) {
    return 1 - Math.pow(1 - clamp(t, 0, 1), 3);
  }

  function prefersReducedMotion() {
    try {
      return !!(global.matchMedia && global.matchMedia("(prefers-reduced-motion: reduce)").matches);
    } catch (_) {
      return false;
    }
  }

  /* ── Theme Token Reader (Live Sync with design_system/tokens.css) ── */
  function readThemeTokens() {
    var cs = global.getComputedStyle(document.documentElement);
    function get(name, fallback) {
      var v = (cs.getPropertyValue(name) || "").trim();
      return v || fallback;
    }
    var isDark = document.documentElement.dataset.theme === "dark";
    return {
      isDark: isDark,
      bg: get("--bg", isDark ? "#0A1416" : "#F7F8F6"),
      surface: get("--surface", isDark ? "#102023" : "#FFFFFF"),
      surfaceAlt: get("--surface-alt", isDark ? "#162A2E" : "#EFF2F0"),
      ink: get("--ink", isDark ? "#E9F5F3" : "#062A2E"),
      text: get("--text", isDark ? "#E3ECEB" : "#0E1A1C"),
      muted: get("--muted", isDark ? "#8FA5A3" : "#50605F"),
      subtle: get("--subtle", isDark ? "#6A8280" : "#6E7F7D"),
      border: get("--border", isDark ? "#1E3336" : "#E1E6E4"),
      borderStrong: get("--border-strong", isDark ? "#2E4B50" : "#C5CFCC"),
      primary: get("--primary", isDark ? "#2BB3A6" : "#0B7A75"),
      primarySoft: get("--primary-soft", isDark ? "#0F2E2E" : "#E6F4F2"),
      accent: get("--accent", isDark ? "#F2B92A" : "#E0A100"),
      accentSoft: get("--accent-soft", isDark ? "#2E2611" : "#FDF4D8"),
      up: get("--up", isDark ? "#FF5A5F" : "#E5303B"),
      upSoft: get("--up-soft", isDark ? "#35161A" : "#FDECEC"),
      down: get("--down", isDark ? "#4C8DFF" : "#2463EB"),
      downSoft: get("--down-soft", isDark ? "#132340" : "#EBF2FE"),
      flat: get("--flat", isDark ? "#94A3B8" : "#6B7280"),
      fontBody: get("--font-body", "sans-serif"),
      fontNum: get("--font-num", "monospace")
    };
  }

  function hexToRgba(color, alpha) {
    if (!color) return "rgba(100,116,139," + alpha + ")";
    var c = color.trim();
    if (c.indexOf("rgb(") === 0) {
      return c.replace("rgb(", "rgba(").replace(")", "," + alpha + ")");
    }
    if (c[0] === "#") {
      var hex = c.slice(1);
      if (hex.length === 3) {
        hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
      }
      if (hex.length === 6) {
        var r = parseInt(hex.slice(0, 2), 16);
        var g = parseInt(hex.slice(2, 4), 16);
        var b = parseInt(hex.slice(4, 6), 16);
        return "rgba(" + r + "," + g + "," + b + "," + alpha + ")";
      }
    }
    return c;
  }

  /* ── URL & Fetch Cache Helpers ── */
  function resolveDataUrl(filePath, indexUrl) {
    if (!filePath) return "";
    if (/^https?:\/\//i.test(filePath)) return filePath;
    if (filePath.charAt(0) === "/") {
      // Respect subpath prefix if indexUrl has one (e.g. /ipo/data/...)
      var idxMarker = "/data/";
      var pos = (indexUrl || "").indexOf(idxMarker);
      if (pos > 0 && filePath.indexOf(idxMarker) === 0) {
        return indexUrl.slice(0, pos) + filePath;
      }
      return filePath;
    }
    var base = (indexUrl || DEFAULT_INDEX_URL).replace(/[^/]+$/, "");
    return base + filePath;
  }

  function fetchIndex(indexUrl) {
    var url = indexUrl || DEFAULT_INDEX_URL;
    if (!indexCache[url]) {
      indexCache[url] = fetch(url, { credentials: "same-origin" })
        .then(function (res) {
          if (!res.ok) return null;
          return res.json();
        })
        .catch(function () {
          return null;
        });
    }
    return indexCache[url];
  }

  function lookupIndexEntry(indexData, stockCode) {
    if (!indexData || !stockCode) return null;
    var code = String(stockCode).trim();
    if (indexData[code]) return indexData[code];
    var upper = code.toUpperCase();
    if (indexData[upper]) return indexData[upper];
    var lower = code.toLowerCase();
    if (indexData[lower]) return indexData[lower];
    var keys = Object.keys(indexData);
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].toUpperCase() === upper) return indexData[keys[i]];
    }
    return null;
  }

  function fetchStockPayload(url) {
    if (!url) return Promise.resolve(null);
    if (!payloadCache[url]) {
      payloadCache[url] = fetch(url, { credentials: "same-origin" })
        .then(function (res) {
          if (!res.ok) return null;
          return res.json();
        })
        .catch(function () {
          return null;
        });
    }
    return payloadCache[url];
  }

  /* ── Data Normalization ── */
  function normalizeBars(bars, offeringPrice, netFloat) {
    if (!Array.isArray(bars) || !bars.length) return [];
    var runningVol = 0;
    return bars.map(function (b) {
      var o = Number(b.o);
      var h = Number(b.h);
      var l = Number(b.l);
      var c = Number(b.c);
      var v = Math.max(0, Number(b.v) || 0);
      runningVol += v;
      var cumV = isFinite(Number(b.cum_v)) && Number(b.cum_v) > 0 ? Number(b.cum_v) : runningVol;
      var retPct = isFinite(Number(b.ret_pct))
        ? Number(b.ret_pct)
        : (offeringPrice > 0 ? ((c - offeringPrice) / offeringPrice) * 100 : 0);
      var cumTurn = isFinite(Number(b.cum_turnover_pct))
        ? Number(b.cum_turnover_pct)
        : (netFloat > 0 ? (cumV / netFloat) * 100 : 0);
      return {
        t: String(b.t || ""),
        o: o,
        h: h,
        l: l,
        c: c,
        v: v,
        cum_v: cumV,
        ret_pct: retPct,
        cum_turnover_pct: cumTurn
      };
    });
  }

  function normalizePayload(raw) {
    if (!raw || typeof raw !== "object") return null;
    var offering = Number(raw.offering_price_krw) || 0;
    var netFloat = Number(raw.net_float_shares) || 0;
    var summary = raw.summary && typeof raw.summary === "object" ? raw.summary : {};
    var bars5m = normalizeBars(raw.bars_5m, offering, netFloat);
    var bars1m = normalizeBars(raw.bars_1m_open60, offering, netFloat);
    var mode = raw.mode === "intraday_actual" && bars5m.length > 0 ? "intraday_actual" : "ohlc_summary";

    return {
      schema_version: raw.schema_version || "1.0",
      stock_code: String(raw.stock_code || ""),
      corp_name: String(raw.corp_name || ""),
      listing_date: String(raw.listing_date || ""),
      offering_price_krw: offering,
      net_float_shares: netFloat,
      mode: mode,
      source: String(raw.source || ""),
      summary: {
        open_krw: Number(summary.open_krw) || 0,
        high_krw: Number(summary.high_krw) || 0,
        low_krw: Number(summary.low_krw) || 0,
        close_krw: Number(summary.close_krw) || 0,
        total_volume: Number(summary.total_volume) || 0,
        rel_turnover_pct: Number(summary.rel_turnover_pct) || 0,
        peak_time: summary.peak_time ? String(summary.peak_time) : "",
        low_time: summary.low_time ? String(summary.low_time) : "",
        intraday_shape: summary.intraday_shape ? String(summary.intraday_shape) : ""
      },
      bars_5m: bars5m,
      bars_1m_open60: bars1m
    };
  }

  function inferOhlcFlowPoints(data) {
    var s = data.summary;
    var off = data.offering_price_krw;
    function ret(price) {
      return off > 0 ? ((price - off) / off) * 100 : 0;
    }

    var highFirst = true;
    if (s.peak_time && s.low_time) {
      highFirst = s.peak_time <= s.low_time;
    } else if (s.intraday_shape) {
      var sh = s.intraday_shape.toUpperCase();
      if (sh.indexOf("BULL") !== -1 || sh.indexOf("REBOUND") !== -1 || sh.indexOf("DIP") !== -1) {
        highFirst = false;
      } else if (sh.indexOf("BEAR") !== -1 || sh.indexOf("FADE") !== -1 || sh.indexOf("WICK") !== -1 || sh.indexOf("SPIKE") !== -1) {
        highFirst = true;
      } else {
        highFirst = s.close_krw < s.open_krw;
      }
    } else {
      highFirst = s.close_krw < s.open_krw;
    }

    var pOpen = { key: "open", label: "시가", sub: "09:00", price: s.open_krw, ret: ret(s.open_krw) };
    var pHigh = { key: "high", label: "고가", sub: s.peak_time || "장중 고점", price: s.high_krw, ret: ret(s.high_krw) };
    var pLow = { key: "low", label: "저가", sub: s.low_time || "장중 저점", price: s.low_krw, ret: ret(s.low_krw) };
    var pClose = { key: "close", label: "종가", sub: "15:30", price: s.close_krw, ret: ret(s.close_krw) };

    return highFirst ? [pOpen, pHigh, pLow, pClose] : [pOpen, pLow, pHigh, pClose];
  }

  /* ── Canvas Drawing Helpers ── */
  function drawRoundedRect(ctx, x, y, w, h, r) {
    var radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }

  function drawPillTag(ctx, text, cx, cy, bg, fg, borderColor, font) {
    ctx.save();
    ctx.font = font;
    var tw = ctx.measureText(text).width;
    var padX = 6;
    var h = 18;
    var w = tw + padX * 2;
    var x = cx - w / 2;
    var y = cy - h / 2;
    drawRoundedRect(ctx, x, y, w, h, 4);
    ctx.fillStyle = bg;
    ctx.fill();
    if (borderColor) {
      ctx.strokeStyle = borderColor;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.fillStyle = fg;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, cx, cy + 0.5);
    ctx.restore();
    return { x: x, y: y, w: w, h: h };
  }

  /* ── Core Widget Instance ── */
  function ReplayWidget(container, rawPayload, options) {
    this.container = container;
    this.opts = options || {};
    this.data = normalizePayload(rawPayload);
    this.resolution = "5m"; // "5m" | "1m"
    this.chartStyle = "candle"; // "candle" | "line"
    this.speedIdx = 0; // index into SPEEDS
    this.playing = false;
    this.progress = 0; // float: 0 .. (bars.length - 1) + 1
    this.hoverIdx = -1;
    this.rafId = null;
    this.lastTs = 0;
    this.resizeObserver = null;
    this.destroyed = false;
    this.layout = null; // cached canvas geometry for hit testing

    this.buildDom();
    this.bindEvents();
    this.setupResize();

    activeInstances.add(this);

    if (this.data.mode === "intraday_actual") {
      if (prefersReducedMotion()) {
        this.progress = this.getActiveBars().length;
        this.playing = false;
        this.render();
      } else if (this.opts.autoPlay !== false) {
        this.progress = 0.01;
        this.play();
      } else {
        this.progress = this.getActiveBars().length;
        this.render();
      }
    } else {
      this.render();
    }
  }

  ReplayWidget.prototype.getActiveBars = function () {
    if (!this.data) return [];
    if (this.resolution === "1m" && this.data.bars_1m_open60.length > 0) {
      return this.data.bars_1m_open60;
    }
    return this.data.bars_5m;
  };

  ReplayWidget.prototype.getSpeed = function () {
    return SPEEDS[this.speedIdx] || 1;
  };

  ReplayWidget.prototype.buildDom = function () {
    var d = this.data;
    var isActual = d.mode === "intraday_actual";
    var has1m = d.bars_1m_open60.length > 0;
    var shapeText = SHAPE_LABELS[d.summary.intraday_shape] || d.summary.intraday_shape || "";

    this.container.innerHTML = "";
    this.container.classList.add("ipo-replay-mounted");

    var root = document.createElement("div");
    root.className = "ipo-replay-card" + (isActual ? "" : " is-ohlc-fallback");
    this.el = root;

    /* 1) Header + Badges */
    var headHtml =
      '<div class="ipo-replay-head">' +
        '<div class="ipo-replay-title-wrap">' +
          '<div class="ipo-replay-badges">' +
            '<span class="ipo-replay-badge ' + (isActual ? "is-live" : "is-fallback") + '">' +
              (isActual ? "⚡ 상장당일 분봉 고속 리플레이" : "📊 분봉 보관기간 만료 · KRX 일봉 OHLC 요약 흐름") +
            "</span>" +
            (d.summary.intraday_shape
              ? '<span class="ipo-replay-badge is-shape" title="' + escapeAttr(shapeText) + '">' + escapeHtml(d.summary.intraday_shape) + "</span>"
              : "") +
          "</div>" +
          '<h4 class="ipo-replay-title">' +
            escapeHtml(d.corp_name || d.stock_code) +
            (d.stock_code ? ' <span class="ipo-replay-code">' + escapeHtml(d.stock_code) + "</span>" : "") +
            (d.listing_date ? ' <span class="ipo-replay-date">' + escapeHtml(d.listing_date) + " 상장</span>" : "") +
          "</h4>" +
        "</div>" +
        '<div class="ipo-replay-offer">' +
          '<span class="ipo-replay-offer-lbl">확정 공모가</span>' +
          '<strong class="ipo-replay-offer-val">' + fmtKrw(d.offering_price_krw) + "</strong>" +
        "</div>" +
      "</div>";

    /* 2) Real-time HUD */
    var hudHtml =
      '<div class="ipo-replay-hud" role="status" aria-live="off">' +
        '<div class="ipo-hud-cell is-time">' +
          '<span class="ipo-hud-lbl">시각</span>' +
          '<strong class="ipo-hud-val" data-hud="time">' + (isActual ? "09:00" : "종가 기준") + "</strong>" +
        "</div>" +
        '<div class="ipo-hud-cell">' +
          '<span class="ipo-hud-lbl">현재가</span>' +
          '<strong class="ipo-hud-val" data-hud="price">' + fmtKrw(d.summary.close_krw) + "</strong>" +
        "</div>" +
        '<div class="ipo-hud-cell">' +
          '<span class="ipo-hud-lbl">공모가 대비</span>' +
          '<strong class="ipo-hud-val" data-hud="ret">—</strong>' +
        "</div>" +
        '<div class="ipo-hud-cell">' +
          '<span class="ipo-hud-lbl">누적 거래량</span>' +
          '<strong class="ipo-hud-val" data-hud="vol">' + fmtVolCompact(d.summary.total_volume) + "</strong>" +
        "</div>" +
        '<div class="ipo-hud-cell">' +
          '<span class="ipo-hud-lbl">상대회전율</span>' +
          '<strong class="ipo-hud-val" data-hud="turn">' + (isFinite(d.summary.rel_turnover_pct) ? d.summary.rel_turnover_pct.toFixed(1) + "%" : "—") + "</strong>" +
        "</div>" +
      "</div>";

    /* 3) Resolution & Chart Style Bar (for actual mode) */
    var modeBarHtml = "";
    if (isActual) {
      modeBarHtml =
        '<div class="ipo-replay-modebar">' +
          '<div class="ipo-seg-group" role="tablist" aria-label="분봉 단위 선택">' +
            '<button type="button" class="ipo-seg-btn is-active" data-res="5m" role="tab" aria-selected="true">전체 5분봉 (' + d.bars_5m.length + "봉 · ~8초)</button>" +
            '<button type="button" class="ipo-seg-btn' + (has1m ? "" : " is-disabled") + '" data-res="1m" role="tab" aria-selected="false"' +
              (has1m ? "" : ' disabled aria-disabled="true" title="초반 1시간 1분봉 데이터가 제공되지 않는 종목입니다"') +
            ">초반 1시간 1분봉" + (has1m ? " (09:00~10:00)" : " (미제공)") + "</button>" +
          "</div>" +
          '<div class="ipo-seg-group ipo-style-group" role="group" aria-label="차트 표시 방식">' +
            '<button type="button" class="ipo-seg-btn is-active" data-style="candle">캔들</button>' +
            '<button type="button" class="ipo-seg-btn" data-style="line">라인</button>' +
          "</div>" +
        "</div>";
    }

    /* 4) Canvas Stage + Floating Tooltip */
    var stageHtml =
      '<div class="ipo-replay-stage' + (isActual ? "" : " is-summary-stage") + '">' +
        '<canvas class="ipo-replay-canvas" aria-label="' + escapeAttr((d.corp_name || "IPO") + " 상장당일 주가 및 거래량 차트") + '"></canvas>' +
        '<div class="ipo-replay-tooltip" hidden></div>' +
      "</div>";

    /* 5) Relative Turnover Progress Gauge Bar */
    var turnHtml =
      '<div class="ipo-turnover-bar-wrap" aria-label="실질 유통주수 대비 누적 상대회전율 게이지">' +
        '<div class="ipo-turnover-bar-head">' +
          '<span class="ipo-turnover-lbl">실질 유통주수 대비 ' + (isActual ? "누적 상대회전율" : "당일 총 상대회전율") +
            (d.net_float_shares > 0 ? ' <span class="ipo-turnover-sub">(유통 ' + fmtVolCompact(d.net_float_shares) + ")</span>" : "") +
          "</span>" +
          '<strong class="ipo-turnover-val" data-turnover-text>0.0%</strong>' +
        "</div>" +
        '<div class="ipo-turnover-track">' +
          '<div class="ipo-turnover-fill" data-turnover-fill style="width:0%"></div>' +
        "</div>" +
        '<div class="ipo-turnover-ticks" data-turnover-ticks></div>' +
      "</div>";

    /* 6) Playback Controls (actual mode) OR OHLC Summary Metrics Footer (fallback mode) */
    var controlsHtml = "";
    if (isActual) {
      controlsHtml =
        '<div class="ipo-replay-controls">' +
          '<div class="ipo-ctrl-btns">' +
            '<button type="button" class="ipo-ctrl-btn is-primary" data-act="toggle" aria-label="재생 또는 정지">▶ 재생</button>' +
            '<button type="button" class="ipo-ctrl-btn" data-act="replay" aria-label="처음부터 다시보기">↻ 다시보기</button>' +
            '<div class="ipo-speed-group" role="group" aria-label="재생 배속">' +
              '<button type="button" class="ipo-speed-btn is-active" data-speed="0">1x</button>' +
              '<button type="button" class="ipo-speed-btn" data-speed="1">2x</button>' +
              '<button type="button" class="ipo-speed-btn" data-speed="2">4x</button>' +
            "</div>" +
          "</div>" +
          '<div class="ipo-scrubber-wrap">' +
            '<span class="ipo-scrub-time" data-scrub-start>09:00</span>' +
            '<div class="ipo-scrubber" data-scrubber role="slider" tabindex="0" aria-label="타임라인 스크러버" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">' +
              '<div class="ipo-scrubber-track">' +
                '<div class="ipo-scrubber-fill" data-scrub-fill></div>' +
                '<div class="ipo-scrubber-thumb" data-scrub-thumb></div>' +
              "</div>" +
            "</div>" +
            '<span class="ipo-scrub-time" data-scrub-end>15:30</span>' +
          "</div>" +
        "</div>";
    } else {
      var off = d.offering_price_krw;
      function pctTxt(p) {
        return off > 0 && p > 0 ? fmtPct(((p - off) / off) * 100, 1) : "—";
      }
      controlsHtml =
        '<div class="ipo-ohlc-summary-grid">' +
          '<div class="ipo-ohlc-stat"><span>시가 (09:00)</span><strong>' + fmtKrw(d.summary.open_krw) + ' <em>' + pctTxt(d.summary.open_krw) + "</em></strong></div>" +
          '<div class="ipo-ohlc-stat"><span>고가' + (d.summary.peak_time ? " (" + escapeHtml(d.summary.peak_time) + ")" : "") + '</span><strong class="is-up">' + fmtKrw(d.summary.high_krw) + ' <em>' + pctTxt(d.summary.high_krw) + "</em></strong></div>" +
          '<div class="ipo-ohlc-stat"><span>저가' + (d.summary.low_time ? " (" + escapeHtml(d.summary.low_time) + ")" : "") + '</span><strong class="is-down">' + fmtKrw(d.summary.low_krw) + ' <em>' + pctTxt(d.summary.low_krw) + "</em></strong></div>" +
          '<div class="ipo-ohlc-stat"><span>종가 (15:30)</span><strong>' + fmtKrw(d.summary.close_krw) + ' <em>' + pctTxt(d.summary.close_krw) + "</em></strong></div>" +
        "</div>" +
        '<p class="ipo-replay-foot-note">※ 분봉 보관기간 만료로 실측 KRX 일봉 OHLC 4구간 요약 흐름과 당일 총거래량·상대회전율을 표시합니다. (임의 분봉 보간 미사용)</p>';
    }

    root.innerHTML = headHtml + hudHtml + modeBarHtml + stageHtml + turnHtml + controlsHtml;
    this.container.appendChild(root);

    /* Cache DOM refs */
    this.canvas = root.querySelector(".ipo-replay-canvas");
    this.ctx = this.canvas.getContext("2d");
    this.stageEl = root.querySelector(".ipo-replay-stage");
    this.tooltipEl = root.querySelector(".ipo-replay-tooltip");

    this.hud = {
      time: root.querySelector('[data-hud="time"]'),
      price: root.querySelector('[data-hud="price"]'),
      ret: root.querySelector('[data-hud="ret"]'),
      vol: root.querySelector('[data-hud="vol"]'),
      turn: root.querySelector('[data-hud="turn"]')
    };

    this.turnTextEl = root.querySelector("[data-turnover-text]");
    this.turnFillEl = root.querySelector("[data-turnover-fill]");
    this.turnTicksEl = root.querySelector("[data-turnover-ticks]");

    this.toggleBtn = root.querySelector('[data-act="toggle"]');
    this.replayBtn = root.querySelector('[data-act="replay"]');
    this.scrubberEl = root.querySelector("[data-scrubber]");
    this.scrubFillEl = root.querySelector("[data-scrub-fill]");
    this.scrubThumbEl = root.querySelector("[data-scrub-thumb]");
    this.scrubStartEl = root.querySelector("[data-scrub-start]");
    this.scrubEndEl = root.querySelector("[data-scrub-end]");

    this.updateTurnoverTicks();
    this.updateScrubLabels();
  };

  ReplayWidget.prototype.updateTurnoverTicks = function () {
    if (!this.turnTicksEl || !this.data) return;
    var maxTurn = this.getMaxTurnoverScale();
    var step = maxTurn / 4;
    var html = "";
    for (var i = 0; i <= 4; i++) {
      html += "<span>" + Math.round(step * i) + "%</span>";
    }
    this.turnTicksEl.innerHTML = html;
  };

  ReplayWidget.prototype.getMaxTurnoverScale = function () {
    var total = Number(this.data.summary.rel_turnover_pct) || 0;
    var bars = this.getActiveBars();
    if (bars.length) {
      var lastTurn = bars[bars.length - 1].cum_turnover_pct || 0;
      if (lastTurn > total) total = lastTurn;
    }
    if (total <= 100) return 100;
    if (total <= 200) return 200;
    if (total <= 400) return 400;
    if (total <= 600) return 600;
    if (total <= 1000) return 1000;
    return Math.ceil(total / 400) * 400;
  };

  ReplayWidget.prototype.updateScrubLabels = function () {
    if (!this.scrubStartEl || !this.scrubEndEl) return;
    var bars = this.getActiveBars();
    if (bars.length) {
      this.scrubStartEl.textContent = "09:00";
      this.scrubEndEl.textContent = bars[bars.length - 1].t || (this.resolution === "1m" ? "10:00" : "15:30");
    }
  };

  ReplayWidget.prototype.bindEvents = function () {
    var self = this;

    if (this.toggleBtn) {
      this.toggleBtn.addEventListener("click", function () {
        if (self.playing) {
          self.pause();
        } else {
          var bars = self.getActiveBars();
          if (self.progress >= bars.length - 0.01) {
            self.progress = 0.01;
          }
          self.play();
        }
      });
    }

    if (this.replayBtn) {
      this.replayBtn.addEventListener("click", function () {
        self.hoverIdx = -1;
        self.hideTooltip();
        self.progress = 0.01;
        self.play();
      });
    }

    /* Speed buttons */
    this.el.querySelectorAll("[data-speed]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        self.speedIdx = parseInt(btn.getAttribute("data-speed"), 10) || 0;
        self.el.querySelectorAll("[data-speed]").forEach(function (b) {
          b.classList.toggle("is-active", b === btn);
        });
      });
    });

    /* Resolution toggle (5m / 1m) */
    this.el.querySelectorAll("[data-res]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        if (btn.disabled) return;
        var nextRes = btn.getAttribute("data-res");
        if (nextRes === self.resolution) return;
        self.resolution = nextRes;
        self.hoverIdx = -1;
        self.hideTooltip();
        self.el.querySelectorAll("[data-res]").forEach(function (b) {
          var active = b === btn;
          b.classList.toggle("is-active", active);
          b.setAttribute("aria-selected", active ? "true" : "false");
        });
        self.updateScrubLabels();
        self.updateTurnoverTicks();
        if (prefersReducedMotion()) {
          self.progress = self.getActiveBars().length;
          self.pause();
          self.render();
        } else {
          self.progress = 0.01;
          self.play();
        }
      });
    });

    /* Chart style toggle (candle / line) */
    this.el.querySelectorAll("[data-style]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        self.chartStyle = btn.getAttribute("data-style") || "candle";
        self.el.querySelectorAll("[data-style]").forEach(function (b) {
          b.classList.toggle("is-active", b === btn);
        });
        self.render();
      });
    });

    /* Scrubber drag (mouse + touch via Pointer Events with fallback) */
    if (this.scrubberEl) {
      var dragging = false;
      var seekByClientX = function (clientX) {
        var rect = self.scrubberEl.getBoundingClientRect();
        if (rect.width <= 0) return;
        var ratio = clamp((clientX - rect.left) / rect.width, 0, 1);
        var bars = self.getActiveBars();
        self.progress = Math.max(1, ratio * bars.length);
        self.hoverIdx = -1;
        self.hideTooltip();
        self.render();
      };

      this.scrubberEl.addEventListener("pointerdown", function (ev) {
        dragging = true;
        self.pause();
        if (self.scrubberEl.setPointerCapture) {
          try { self.scrubberEl.setPointerCapture(ev.pointerId); } catch (_) {}
        }
        seekByClientX(ev.clientX);
      });
      this.scrubberEl.addEventListener("pointermove", function (ev) {
        if (!dragging) return;
        seekByClientX(ev.clientX);
      });
      var endDrag = function () { dragging = false; };
      this.scrubberEl.addEventListener("pointerup", endDrag);
      this.scrubberEl.addEventListener("pointercancel", endDrag);

      this.scrubberEl.addEventListener("keydown", function (ev) {
        var bars = self.getActiveBars();
        if (!bars.length) return;
        if (ev.key === "ArrowLeft" || ev.key === "ArrowDown") {
          ev.preventDefault();
          self.pause();
          self.progress = clamp(self.progress - 1, 1, bars.length);
          self.render();
        } else if (ev.key === "ArrowRight" || ev.key === "ArrowUp") {
          ev.preventDefault();
          self.pause();
          self.progress = clamp(self.progress + 1, 1, bars.length);
          self.render();
        } else if (ev.key === "Home") {
          ev.preventDefault();
          self.pause();
          self.progress = 1;
          self.render();
        } else if (ev.key === "End") {
          ev.preventDefault();
          self.pause();
          self.progress = bars.length;
          self.render();
        }
      });
    }

    /* Canvas Crosshair & Tooltip (Mouse + Touch) */
    if (this.canvas) {
      var handlePointer = function (clientX, clientY) {
        if (self.data.mode !== "intraday_actual" || !self.layout) return;
        var rect = self.canvas.getBoundingClientRect();
        var x = clientX - rect.left;
        var y = clientY - rect.top;
        var L = self.layout;
        if (x < L.padL || x > L.w - L.padR || y < L.padT || y > L.h - L.padB) {
          if (self.hoverIdx !== -1) {
            self.hoverIdx = -1;
            self.hideTooltip();
            self.render();
          }
          return;
        }
        var bars = self.getActiveBars();
        var visibleCount = Math.min(bars.length, Math.max(1, Math.ceil(self.progress)));
        var rawIdx = Math.floor(((x - L.padL) / Math.max(1, L.plotW)) * bars.length);
        var idx = clamp(rawIdx, 0, visibleCount - 1);
        self.hoverIdx = idx;
        self.render();
        self.showTooltip(idx, x, y, rect.width);
      };

      this.canvas.addEventListener("mousemove", function (ev) {
        handlePointer(ev.clientX, ev.clientY);
      });
      this.canvas.addEventListener("mouseleave", function () {
        if (self.hoverIdx !== -1) {
          self.hoverIdx = -1;
          self.hideTooltip();
          self.render();
        }
      });
      this.canvas.addEventListener("touchstart", function (ev) {
        if (ev.touches && ev.touches.length === 1) {
          handlePointer(ev.touches[0].clientX, ev.touches[0].clientY);
        }
      }, { passive: true });
      this.canvas.addEventListener("touchmove", function (ev) {
        if (ev.touches && ev.touches.length === 1) {
          handlePointer(ev.touches[0].clientX, ev.touches[0].clientY);
        }
      }, { passive: true });
    }
  };

  ReplayWidget.prototype.setupResize = function () {
    var self = this;
    if (typeof ResizeObserver !== "undefined" && this.stageEl) {
      this.resizeObserver = new ResizeObserver(function () {
        if (!self.destroyed) self.render();
      });
      this.resizeObserver.observe(this.stageEl);
    }
  };

  ReplayWidget.prototype.play = function () {
    if (this.data.mode !== "intraday_actual" || this.destroyed) return;
    if (this.playing) return;
    this.playing = true;
    this.lastTs = 0;
    this.updatePlayButton();
    var self = this;
    function tick(ts) {
      if (!self.playing || self.destroyed) return;
      if (!self.lastTs) self.lastTs = ts;
      var dt = Math.min(64, ts - self.lastTs);
      self.lastTs = ts;

      var bars = self.getActiveBars();
      var totalBars = bars.length;
      if (totalBars <= 0) {
        self.pause();
        return;
      }
      var durationMs = BASE_DURATION_MS / self.getSpeed();
      var deltaBars = (dt / durationMs) * totalBars;
      self.progress += deltaBars;

      if (self.progress >= totalBars) {
        self.progress = totalBars;
        self.playing = false;
        self.updatePlayButton();
        self.render();
        return;
      }

      self.render();
      self.rafId = requestAnimationFrame(tick);
    }
    this.rafId = requestAnimationFrame(tick);
  };

  ReplayWidget.prototype.pause = function () {
    this.playing = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.updatePlayButton();
  };

  ReplayWidget.prototype.updatePlayButton = function () {
    if (!this.toggleBtn) return;
    this.toggleBtn.textContent = this.playing ? "⏸ 정지" : "▶ 재생";
    this.toggleBtn.setAttribute("aria-pressed", this.playing ? "true" : "false");
    if (this.hud.time) {
      this.hud.time.classList.toggle("is-playing", this.playing);
    }
  };

  ReplayWidget.prototype.showTooltip = function (idx, mouseX, mouseY, stageW) {
    if (!this.tooltipEl) return;
    var bars = this.getActiveBars();
    var b = bars[idx];
    if (!b) return;
    var isUp = b.c >= b.o;
    var retClass = b.ret_pct > 0 ? "is-up" : (b.ret_pct < 0 ? "is-down" : "");

    this.tooltipEl.innerHTML =
      '<div class="ipo-tt-head">' +
        "<strong>" + escapeHtml(b.t) + "</strong>" +
        '<span class="ipo-tt-ret ' + retClass + '">' + fmtPct(b.ret_pct, 2) + "</span>" +
      "</div>" +
      '<div class="ipo-tt-grid">' +
        "<span>시가</span><b>" + fmtNum(b.o) + "</b>" +
        "<span>고가</span><b class=\"is-up\">" + fmtNum(b.h) + "</b>" +
        "<span>저가</span><b class=\"is-down\">" + fmtNum(b.l) + "</b>" +
        "<span>종가</span><b class=\"" + (isUp ? "is-up" : "is-down") + "\">" + fmtNum(b.c) + "</b>" +
        "<span>봉 거래량</span><b>" + fmtVolCompact(b.v) + "</b>" +
        "<span>누적 회전율</span><b>" + b.cum_turnover_pct.toFixed(1) + "%</b>" +
      "</div>";

    this.tooltipEl.hidden = false;
    var ttW = this.tooltipEl.offsetWidth || 172;
    var ttH = this.tooltipEl.offsetHeight || 110;
    var left = mouseX + 14;
    if (left + ttW > stageW - 8) {
      left = Math.max(8, mouseX - ttW - 14);
    }
    var top = clamp(mouseY - ttH / 2, 8, Math.max(8, (this.stageEl.clientHeight || 280) - ttH - 8));
    this.tooltipEl.style.left = left + "px";
    this.tooltipEl.style.top = top + "px";
  };

  ReplayWidget.prototype.hideTooltip = function () {
    if (this.tooltipEl) this.tooltipEl.hidden = true;
  };

  ReplayWidget.prototype.updateHud = function (bar) {
    var d = this.data;
    if (d.mode !== "intraday_actual" || !bar) {
      var off = d.offering_price_krw;
      var closeRet = off > 0 && d.summary.close_krw > 0 ? ((d.summary.close_krw - off) / off) * 100 : null;
      if (this.hud.time) this.hud.time.textContent = "종가 (15:30)";
      if (this.hud.price) this.hud.price.textContent = fmtKrw(d.summary.close_krw);
      if (this.hud.ret) {
        this.hud.ret.textContent = closeRet !== null ? fmtPct(closeRet, 2) : "—";
        this.hud.ret.className = "ipo-hud-val " + (closeRet > 0 ? "is-up" : (closeRet < 0 ? "is-down" : ""));
      }
      if (this.hud.vol) this.hud.vol.textContent = fmtVolCompact(d.summary.total_volume);
      if (this.hud.turn) this.hud.turn.textContent = isFinite(d.summary.rel_turnover_pct) ? d.summary.rel_turnover_pct.toFixed(1) + "%" : "—";
      this.updateTurnoverGauge(d.summary.rel_turnover_pct || 0);
      return;
    }

    if (this.hud.time) this.hud.time.textContent = bar.t || "09:00";
    if (this.hud.price) this.hud.price.textContent = fmtKrw(bar.c);
    if (this.hud.ret) {
      this.hud.ret.textContent = fmtPct(bar.ret_pct, 2);
      this.hud.ret.className = "ipo-hud-val " + (bar.ret_pct > 0 ? "is-up" : (bar.ret_pct < 0 ? "is-down" : ""));
    }
    if (this.hud.vol) this.hud.vol.textContent = fmtVolCompact(bar.cum_v);
    if (this.hud.turn) this.hud.turn.textContent = bar.cum_turnover_pct.toFixed(1) + "%";
    this.updateTurnoverGauge(bar.cum_turnover_pct);
  };

  ReplayWidget.prototype.updateTurnoverGauge = function (pct) {
    var val = Math.max(0, Number(pct) || 0);
    var maxScale = this.getMaxTurnoverScale();
    var fillPct = clamp((val / Math.max(1, maxScale)) * 100, 0, 100);
    if (this.turnTextEl) this.turnTextEl.textContent = val.toFixed(1) + "%";
    if (this.turnFillEl) this.turnFillEl.style.width = fillPct.toFixed(2) + "%";
  };

  ReplayWidget.prototype.updateScrubber = function () {
    if (!this.scrubberEl) return;
    var bars = this.getActiveBars();
    var ratio = bars.length > 0 ? clamp(this.progress / bars.length, 0, 1) : 0;
    var pct = (ratio * 100).toFixed(2) + "%";
    if (this.scrubFillEl) this.scrubFillEl.style.width = pct;
    if (this.scrubThumbEl) this.scrubThumbEl.style.left = pct;
    this.scrubberEl.setAttribute("aria-valuenow", String(Math.round(ratio * 100)));
  };

  ReplayWidget.prototype.render = function () {
    if (this.destroyed || !this.canvas || !this.ctx) return;
    var cssW = this.stageEl.clientWidth || 320;
    var isCompact = cssW < 460;
    var cssH = this.data.mode === "intraday_actual" ? (isCompact ? 290 : 340) : (isCompact ? 200 : 230);

    var dpr = Math.min(3, global.devicePixelRatio || 1);
    var targetW = Math.round(cssW * dpr);
    var targetH = Math.round(cssH * dpr);
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
      this.canvas.style.width = cssW + "px";
      this.canvas.style.height = cssH + "px";
    }

    var ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var theme = readThemeTokens();

    ctx.clearRect(0, 0, cssW, cssH);
    ctx.fillStyle = theme.surface;
    ctx.fillRect(0, 0, cssW, cssH);

    if (this.data.mode === "intraday_actual") {
      this.renderIntradayCanvas(ctx, cssW, cssH, theme, isCompact);
      this.updateScrubber();
    } else {
      this.renderOhlcFallbackCanvas(ctx, cssW, cssH, theme, isCompact);
      this.updateHud(null);
    }
  };

  ReplayWidget.prototype.renderIntradayCanvas = function (ctx, w, h, theme, isCompact) {
    var bars = this.getActiveBars();
    if (!bars.length) return;

    var offering = this.data.offering_price_krw;
    var padL = isCompact ? 10 : 14;
    var padR = isCompact ? 56 : 70;
    var padT = 22;
    var padB = 22;
    var gapH = 18;

    var usableH = h - padT - padB - gapH;
    var priceH = Math.round(usableH * 0.68);
    var volH = usableH - priceH;
    var priceTop = padT;
    var priceBottom = priceTop + priceH;
    var volTop = priceBottom + gapH;
    var volBottom = volTop + volH;
    var plotW = Math.max(60, w - padL - padR);

    this.layout = { w: w, h: h, padL: padL, padR: padR, padT: padT, padB: padB, plotW: plotW, priceTop: priceTop, priceBottom: priceBottom, volTop: volTop, volBottom: volBottom };

    /* Compute global price & volume bounds across full series (prevents jarring Y-axis jumps during replay) */
    var minP = Infinity;
    var maxP = -Infinity;
    var maxV = 0;
    var peakIdx = 0;
    var lowIdx = 0;
    for (var i = 0; i < bars.length; i++) {
      if (bars[i].h > maxP) { maxP = bars[i].h; peakIdx = i; }
      if (bars[i].l < minP) { minP = bars[i].l; lowIdx = i; }
      if (bars[i].v > maxV) maxV = bars[i].v;
    }
    if (offering > 0) {
      if (offering > maxP) maxP = offering;
      if (offering < minP) minP = offering;
    }
    var pSpan = Math.max(1, maxP - minP);
    minP = minP - pSpan * 0.12;
    maxP = maxP + pSpan * 0.14;
    if (maxV <= 0) maxV = 1;

    function xFor(idx) {
      return padL + ((idx + 0.5) / bars.length) * plotW;
    }
    function yForPrice(p) {
      return priceBottom - ((p - minP) / (maxP - minP)) * priceH;
    }
    function yForVol(v) {
      return volBottom - (v / (maxV * 1.12)) * volH;
    }

    var numFont = "500 " + (isCompact ? "10px " : "11px ") + theme.fontNum;
    var labelFont = "700 " + (isCompact ? "10px " : "10.5px ") + theme.fontBody;

    /* 1) Price Horizontal Grid & Right Y-Axis */
    ctx.save();
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 1;
    ctx.font = numFont;
    ctx.fillStyle = theme.muted;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    var gridSteps = 4;
    for (var g = 0; g <= gridSteps; g++) {
      var py = priceTop + (priceH / gridSteps) * g;
      var pv = maxP - ((maxP - minP) / gridSteps) * g;
      ctx.beginPath();
      ctx.moveTo(padL, Math.round(py) + 0.5);
      ctx.lineTo(w - padR, Math.round(py) + 0.5);
      ctx.stroke();
      ctx.fillText(fmtNum(pv), w - padR + 6, py);
    }

    /* Panel divider */
    ctx.strokeStyle = theme.borderStrong;
    ctx.beginPath();
    ctx.moveTo(padL, Math.round(volTop - gapH / 2) + 0.5);
    ctx.lineTo(w - padR, Math.round(volTop - gapH / 2) + 0.5);
    ctx.stroke();

    /* Volume panel label & max tick */
    ctx.fillStyle = theme.subtle;
    ctx.font = "600 10px " + theme.fontBody;
    ctx.textAlign = "left";
    ctx.fillText("거래량", padL + 2, volTop + 6);
    ctx.font = numFont;
    ctx.fillStyle = theme.muted;
    ctx.fillText(fmtVolAxis(maxV), w - padR + 6, volTop + 8);
    ctx.fillText("0", w - padR + 6, volBottom - 4);
    ctx.restore();

    /* 2) Offering Price Baseline (0% dashed) */
    if (offering > 0 && offering >= minP && offering <= maxP) {
      var offY = yForPrice(offering);
      ctx.save();
      ctx.strokeStyle = theme.accent;
      ctx.lineWidth = 1.4;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(padL, offY);
      ctx.lineTo(w - padR, offY);
      ctx.stroke();
      ctx.setLineDash([]);

      var tagW = padR - 6;
      drawRoundedRect(ctx, w - padR + 3, offY - 9, tagW, 18, 4);
      ctx.fillStyle = theme.accent;
      ctx.fill();
      ctx.fillStyle = theme.isDark ? "#062A2E" : "#FFFFFF";
      ctx.font = "700 10px " + theme.fontNum;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("공모가 0%", w - padR + 3 + tagW / 2, offY + 0.5);
      ctx.restore();
    }

    /* 3) Visible Bars & Smooth Tip Interpolation */
    var fullCount = Math.floor(this.progress);
    var frac = this.progress - fullCount;
    var visibleCount = clamp(Math.ceil(this.progress), 1, bars.length);
    var slotW = plotW / bars.length;
    var candleW = Math.max(2, Math.min(12, slotW * 0.68));
    var volBarW = Math.max(1.5, Math.min(11, slotW * 0.72));

    if (this.chartStyle === "line") {
      /* Area + Line mode */
      ctx.save();
      ctx.beginPath();
      for (var li = 0; li < visibleCount; li++) {
        var lb = bars[li];
        var lx = xFor(li);
        var ly = yForPrice(lb.c);
        if (li === 0) ctx.moveTo(lx, ly);
        else ctx.lineTo(lx, ly);
      }
      var lastBar = bars[visibleCount - 1];
      var lineColor = lastBar.ret_pct >= 0 ? theme.up : theme.down;
      ctx.strokeStyle = lineColor;
      ctx.lineWidth = 2;
      ctx.lineJoin = "round";
      ctx.stroke();

      /* Soft area fill */
      ctx.lineTo(xFor(visibleCount - 1), priceBottom);
      ctx.lineTo(xFor(0), priceBottom);
      ctx.closePath();
      var grad = ctx.createLinearGradient(0, priceTop, 0, priceBottom);
      grad.addColorStop(0, hexToRgba(lineColor, theme.isDark ? 0.28 : 0.18));
      grad.addColorStop(1, hexToRgba(lineColor, 0.01));
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.restore();
    }

    /* Candlesticks & Volume Bars */
    for (var bi = 0; bi < visibleCount; bi++) {
      var b = bars[bi];
      var isTip = bi === fullCount && frac > 0 && frac < 1;
      var k = isTip ? easeOutCubic(frac) : 1;
      var cx = xFor(bi);
      var isUp = b.c >= b.o;
      var barColor = isUp ? theme.up : theme.down;

      if (this.chartStyle === "candle") {
        var curC = b.o + (b.c - b.o) * k;
        var curH = b.o + (b.h - b.o) * k;
        var curL = b.o + (b.l - b.o) * k;

        var yH = yForPrice(curH);
        var yL = yForPrice(curL);
        var yO = yForPrice(b.o);
        var yC = yForPrice(curC);

        /* Wick */
        ctx.strokeStyle = barColor;
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(Math.round(cx) + 0.5, yH);
        ctx.lineTo(Math.round(cx) + 0.5, yL);
        ctx.stroke();

        /* Body */
        var bodyTop = Math.min(yO, yC);
        var bodyH = Math.max(1.5, Math.abs(yC - yO));
        ctx.fillStyle = barColor;
        ctx.fillRect(cx - candleW / 2, bodyTop, candleW, bodyH);
      }

      /* Volume bar */
      var curV = b.v * k;
      var vy = yForVol(curV);
      var vh = Math.max(1, volBottom - vy);
      ctx.fillStyle = hexToRgba(barColor, bi === this.hoverIdx ? 0.95 : 0.62);
      ctx.fillRect(cx - volBarW / 2, vy, volBarW, vh);
    }

    /* 4) Key Inflection Point Markers (auto-lit as replay reaches them) */
    var markers = [];
    // Open marker (09:00)
    if (visibleCount >= 1) {
      markers.push({
        idx: 0,
        price: bars[0].o,
        text: "시가 " + fmtNum(bars[0].o),
        bg: theme.surfaceAlt,
        fg: theme.ink,
        border: theme.borderStrong,
        preferAbove: bars[0].o >= (minP + maxP) / 2
      });
    }
    // Peak marker
    if (visibleCount > peakIdx) {
      markers.push({
        idx: peakIdx,
        price: bars[peakIdx].h,
        text: "고점 " + fmtNum(bars[peakIdx].h),
        bg: theme.upSoft,
        fg: theme.up,
        border: theme.up,
        preferAbove: true
      });
    }
    // Low marker
    if (visibleCount > lowIdx && lowIdx !== peakIdx) {
      markers.push({
        idx: lowIdx,
        price: bars[lowIdx].l,
        text: "저점 " + fmtNum(bars[lowIdx].l),
        bg: theme.downSoft,
        fg: theme.down,
        border: theme.down,
        preferAbove: false
      });
    }
    // Close marker (only when full series reached in 5m mode)
    if (this.resolution === "5m" && visibleCount >= bars.length) {
      var lastI = bars.length - 1;
      markers.push({
        idx: lastI,
        price: bars[lastI].c,
        text: "종가 " + fmtNum(bars[lastI].c),
        bg: theme.primarySoft,
        fg: theme.primary,
        border: theme.primary,
        preferAbove: bars[lastI].c < (minP + maxP) / 2
      });
    }

    var placedBoxes = [];
    for (var mi = 0; mi < markers.length; mi++) {
      var m = markers[mi];
      var mx = xFor(m.idx);
      var my = yForPrice(m.price);

      /* Dot on chart */
      ctx.save();
      ctx.beginPath();
      ctx.arc(mx, my, 3.2, 0, Math.PI * 2);
      ctx.fillStyle = m.fg;
      ctx.fill();
      ctx.strokeStyle = theme.surface;
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.restore();

      /* Compute pill position with clamping & basic anti-overlap */
      ctx.font = labelFont;
      var estW = ctx.measureText(m.text).width + 12;
      var lx = clamp(mx, padL + estW / 2 + 2, w - padR - estW / 2 - 2);
      var ly = m.preferAbove ? my - 16 : my + 16;
      ly = clamp(ly, priceTop + 10, priceBottom - 10);

      for (var pi = 0; pi < placedBoxes.length; pi++) {
        var pb = placedBoxes[pi];
        var overlapX = Math.abs(lx - (pb.x + pb.w / 2)) < (estW + pb.w) / 2 + 4;
        var overlapY = Math.abs(ly - (pb.y + pb.h / 2)) < 20;
        if (overlapX && overlapY) {
          ly = m.preferAbove ? ly + 22 : ly - 22;
          ly = clamp(ly, priceTop + 10, priceBottom - 10);
        }
      }
      var box = drawPillTag(ctx, m.text, lx, ly, m.bg, m.fg, m.border, labelFont);
      placedBoxes.push(box);
    }

    /* 5) Time X-Axis Labels */
    ctx.save();
    ctx.font = numFont;
    ctx.fillStyle = theme.muted;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    var tickCount = isCompact ? 4 : 6;
    for (var ti = 0; ti <= tickCount; ti++) {
      var tIdx = Math.min(bars.length - 1, Math.round((ti / tickCount) * (bars.length - 1)));
      var tx = xFor(tIdx);
      var tLabel = bars[tIdx].t || "";
      if (ti === 0) ctx.textAlign = "left";
      else if (ti === tickCount) ctx.textAlign = "right";
      else ctx.textAlign = "center";
      ctx.fillText(tLabel, tx, volBottom + 5);
    }
    ctx.restore();

    /* 6) Hover Crosshair */
    var activeBar = bars[visibleCount - 1];
    if (this.hoverIdx >= 0 && this.hoverIdx < visibleCount) {
      activeBar = bars[this.hoverIdx];
      var hx = xFor(this.hoverIdx);
      var hy = yForPrice(activeBar.c);
      ctx.save();
      ctx.strokeStyle = theme.subtle;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hx, priceTop);
      ctx.lineTo(hx, volBottom);
      ctx.moveTo(padL, hy);
      ctx.lineTo(w - padR, hy);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.beginPath();
      ctx.arc(hx, hy, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = activeBar.c >= activeBar.o ? theme.up : theme.down;
      ctx.fill();
      ctx.strokeStyle = theme.surface;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.restore();
    }

    /* 7) Sync HUD */
    this.updateHud(activeBar);
  };

  ReplayWidget.prototype.renderOhlcFallbackCanvas = function (ctx, w, h, theme, isCompact) {
    var pts = inferOhlcFlowPoints(this.data);
    var offering = this.data.offering_price_krw;
    var padL = isCompact ? 24 : 36;
    var padR = isCompact ? 62 : 76;
    var padT = 32;
    var padB = 36;
    var plotW = Math.max(80, w - padL - padR);
    var plotH = Math.max(60, h - padT - padB);

    var minP = Infinity;
    var maxP = -Infinity;
    for (var i = 0; i < pts.length; i++) {
      if (pts[i].price > 0) {
        if (pts[i].price < minP) minP = pts[i].price;
        if (pts[i].price > maxP) maxP = pts[i].price;
      }
    }
    if (offering > 0) {
      if (offering < minP) minP = offering;
      if (offering > maxP) maxP = offering;
    }
    if (!isFinite(minP) || !isFinite(maxP)) {
      minP = 0;
      maxP = 100;
    }
    var span = Math.max(1, maxP - minP);
    minP -= span * 0.18;
    maxP += span * 0.22;

    function xFor(idx) {
      return padL + (idx / (pts.length - 1)) * plotW;
    }
    function yFor(p) {
      return padT + plotH - ((p - minP) / (maxP - minP)) * plotH;
    }

    var numFont = "500 " + (isCompact ? "10px " : "11px ") + theme.fontNum;

    /* Grid */
    ctx.save();
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 1;
    ctx.font = numFont;
    ctx.fillStyle = theme.muted;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    for (var g = 0; g <= 3; g++) {
      var gy = padT + (plotH / 3) * g;
      var gv = maxP - ((maxP - minP) / 3) * g;
      ctx.beginPath();
      ctx.moveTo(padL, Math.round(gy) + 0.5);
      ctx.lineTo(w - padR, Math.round(gy) + 0.5);
      ctx.stroke();
      ctx.fillText(fmtNum(gv), w - padR + 6, gy);
    }
    ctx.restore();

    /* Offering baseline */
    if (offering > 0 && offering >= minP && offering <= maxP) {
      var offY = yFor(offering);
      ctx.save();
      ctx.strokeStyle = theme.accent;
      ctx.lineWidth = 1.4;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(padL, offY);
      ctx.lineTo(w - padR, offY);
      ctx.stroke();
      ctx.setLineDash([]);
      var tw = padR - 6;
      drawRoundedRect(ctx, w - padR + 3, offY - 9, tw, 18, 4);
      ctx.fillStyle = theme.accent;
      ctx.fill();
      ctx.fillStyle = theme.isDark ? "#062A2E" : "#FFFFFF";
      ctx.font = "700 10px " + theme.fontNum;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("공모가 0%", w - padR + 3 + tw / 2, offY + 0.5);
      ctx.restore();
    }

    /* Smooth 4-point curve */
    var closeUp = this.data.summary.close_krw >= offering;
    var strokeColor = closeUp ? theme.up : theme.down;
    var coords = pts.map(function (pt, idx) {
      return { x: xFor(idx), y: yFor(pt.price), pt: pt };
    });

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(coords[0].x, coords[0].y);
    for (var ci = 0; ci < coords.length - 1; ci++) {
      var p0 = coords[ci];
      var p1 = coords[ci + 1];
      var midX = (p0.x + p1.x) / 2;
      ctx.bezierCurveTo(midX, p0.y, midX, p1.y, p1.x, p1.y);
    }
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 2.6;
    ctx.stroke();

    /* Area fill */
    ctx.lineTo(coords[coords.length - 1].x, padT + plotH);
    ctx.lineTo(coords[0].x, padT + plotH);
    ctx.closePath();
    var grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
    grad.addColorStop(0, hexToRgba(strokeColor, theme.isDark ? 0.25 : 0.16));
    grad.addColorStop(1, hexToRgba(strokeColor, 0.01));
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.restore();

    /* Nodes & Labels */
    for (var ni = 0; ni < coords.length; ni++) {
      var c = coords[ni];
      var pt = c.pt;
      var dotColor = pt.key === "high" ? theme.up : (pt.key === "low" ? theme.down : theme.primary);

      ctx.save();
      ctx.beginPath();
      ctx.arc(c.x, c.y, 5, 0, Math.PI * 2);
      ctx.fillStyle = dotColor;
      ctx.fill();
      ctx.strokeStyle = theme.surface;
      ctx.lineWidth = 2;
      ctx.stroke();

      /* Price + % above/below dot */
      var valText = fmtNum(pt.price) + " (" + fmtPct(pt.ret, 1) + ")";
      ctx.font = "700 " + (isCompact ? "10px " : "11px ") + theme.fontNum;
      var labelY = pt.key === "low" ? c.y + 18 : c.y - 16;
      labelY = clamp(labelY, padT - 12, padT + plotH - 8);
      ctx.fillStyle = pt.key === "high" ? theme.up : (pt.key === "low" ? theme.down : theme.ink);
      ctx.textAlign = ni === 0 ? "left" : (ni === coords.length - 1 ? "right" : "center");
      ctx.textBaseline = "middle";
      ctx.fillText(valText, c.x, labelY);

      /* X-Axis stage label */
      ctx.fillStyle = theme.muted;
      ctx.font = "700 11px " + theme.fontBody;
      ctx.textAlign = ni === 0 ? "left" : (ni === coords.length - 1 ? "right" : "center");
      ctx.fillText(pt.label + " · " + pt.sub, c.x, padT + plotH + 16);
      ctx.restore();
    }
  };

  ReplayWidget.prototype.destroy = function () {
    this.destroyed = true;
    this.pause();
    if (this.resizeObserver) {
      try { this.resizeObserver.disconnect(); } catch (_) {}
      this.resizeObserver = null;
    }
    activeInstances.delete(this);
  };

  /* ── HTML Escaping ── */
  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function escapeAttr(str) {
    return escapeHtml(str).replace(/'/g, "&#39;");
  }

  /* ── Lazy Mount Controller for Post Containers ── */
  function loadAndMountContainer(container) {
    if (container.dataset.replayLoaded === "1") return;
    container.dataset.replayLoaded = "1";

    var stockCode = (container.dataset.stockCode || "").trim();
    var indexUrl = (container.dataset.indexUrl || DEFAULT_INDEX_URL).trim();
    var explicitFile = (container.dataset.fileUrl || "").trim();
    var hideIfMissing = container.dataset.hideIfMissing === "true";

    var resolveFilePromise = explicitFile
      ? Promise.resolve(explicitFile)
      : fetchIndex(indexUrl).then(function (idxData) {
          var entry = lookupIndexEntry(idxData, stockCode);
          return entry && entry.file ? resolveDataUrl(entry.file, indexUrl) : "";
        });

    resolveFilePromise
      .then(function (fileUrl) {
        if (!fileUrl) return null;
        return fetchStockPayload(fileUrl);
      })
      .then(function (payload) {
        if (!payload) {
          if (hideIfMissing) {
            container.hidden = true;
            container.style.minHeight = "0";
          } else {
            container.innerHTML =
              '<div class="ipo-replay-empty">' +
                "<strong>📉 상장당일 분봉 데이터 준비 중</strong>" +
                "<p>KRX 정규장 체결 분봉 집계 후 자동으로 고속 리플레이 차트가 표시됩니다.</p>" +
              "</div>";
            container.classList.add("is-empty");
          }
          return;
        }
        container.hidden = false;
        container._replayWidget = new ReplayWidget(container, payload, { autoPlay: true });
      });
  }

  function initPostMounts() {
    var mounts = document.querySelectorAll("[data-ipo-replay-mount]");
    if (!mounts.length) return;

    mounts.forEach(function (el) {
      if (el.hidden && el.dataset.hideIfMissing === "true") {
        var checkHidden = function () {
          var stockCode = (el.dataset.stockCode || "").trim();
          var indexUrl = (el.dataset.indexUrl || DEFAULT_INDEX_URL).trim();
          if (!stockCode) return;
          fetchIndex(indexUrl).then(function (idxData) {
            var entry = lookupIndexEntry(idxData, stockCode);
            if (!entry || !entry.file) return;
            el.hidden = false;
            if ("IntersectionObserver" in global) {
              var io2 = new IntersectionObserver(
                function (entries) {
                  entries.forEach(function (e) {
                    if (e.isIntersecting) {
                      io2.unobserve(e.target);
                      loadAndMountContainer(e.target);
                    }
                  });
                },
                { rootMargin: "180px 0px" }
              );
              io2.observe(el);
            } else {
              loadAndMountContainer(el);
            }
          });
        };
        if (typeof global.requestIdleCallback === "function") {
          global.requestIdleCallback(checkHidden, { timeout: 1500 });
        } else {
          setTimeout(checkHidden, 400);
        }
        return;
      }

      if ("IntersectionObserver" in global) {
        var io = new IntersectionObserver(
          function (entries) {
            entries.forEach(function (entry) {
              if (entry.isIntersecting) {
                io.unobserve(entry.target);
                loadAndMountContainer(entry.target);
              }
            });
          },
          { rootMargin: "180px 0px" }
        );
        io.observe(el);
      } else {
        loadAndMountContainer(el);
      }
    });
  }

  /* ── Scorecard Modal Controller ── */
  var modalWidget = null;
  var modalReturnFocus = null;

  function getModalEls() {
    var modal = document.getElementById("ipo-replay-modal");
    if (!modal) return null;
    return {
      modal: modal,
      body: modal.querySelector("[data-replay-modal-body]"),
      title: modal.querySelector("[data-replay-modal-title]"),
      closeBtns: modal.querySelectorAll("[data-replay-modal-close]")
    };
  }

  function closeModal() {
    var els = getModalEls();
    if (!els) return;
    if (modalWidget) {
      modalWidget.destroy();
      modalWidget = null;
    }
    els.modal.hidden = true;
    document.body.classList.remove("ipo-replay-modal-open");
    if (modalReturnFocus && typeof modalReturnFocus.focus === "function") {
      try { modalReturnFocus.focus(); } catch (_) {}
    }
    modalReturnFocus = null;
  }

  function openModal(opts) {
    var els = getModalEls();
    if (!els) return;
    modalReturnFocus = document.activeElement;

    if (modalWidget) {
      modalWidget.destroy();
      modalWidget = null;
    }

    var stockCode = (opts.stockCode || "").trim();
    var corpName = (opts.corpName || stockCode).trim();
    var listingDate = (opts.listingDate || "").trim();
    var indexUrl = (opts.indexUrl || els.modal.dataset.indexUrl || DEFAULT_INDEX_URL).trim();

    if (els.title) {
      els.title.textContent = corpName + (stockCode ? " (" + stockCode + ")" : "") + (listingDate ? " · " + listingDate : "");
    }
    els.body.innerHTML =
      '<div class="ipo-replay-skeleton" aria-busy="true">' +
        '<div class="ipo-skel-bar"></div>' +
        '<div class="ipo-skel-canvas">상장당일 분봉 데이터 불러오는 중...</div>' +
      "</div>";

    els.modal.hidden = false;
    document.body.classList.add("ipo-replay-modal-open");

    var closeBtn = els.modal.querySelector(".ipo-modal-close");
    if (closeBtn) closeBtn.focus();

    fetchIndex(indexUrl)
      .then(function (idxData) {
        var entry = lookupIndexEntry(idxData, stockCode);
        if (!entry || !entry.file) return null;
        return fetchStockPayload(resolveDataUrl(entry.file, indexUrl));
      })
      .then(function (payload) {
        if (els.modal.hidden) return; // closed while loading
        if (!payload) {
          els.body.innerHTML =
            '<div class="ipo-replay-empty">' +
              "<strong>📉 " + escapeHtml(corpName) + " 상장당일 분봉 데이터 미등록</strong>" +
              "<p>아직 분봉/OHLC 요약 JSON이 생성되지 않았습니다. 다음 16:35 KST 배치 또는 백필 이후 확인하실 수 있습니다.</p>" +
            "</div>";
          return;
        }
        modalWidget = new ReplayWidget(els.body, payload, { autoPlay: true });
      });
  }

  function initScorecardTriggers() {
    var els = getModalEls();
    if (els) {
      els.closeBtns.forEach(function (btn) {
        btn.addEventListener("click", closeModal);
      });
      document.addEventListener("keydown", function (ev) {
        if (ev.key === "Escape" && !els.modal.hidden) {
          closeModal();
        }
      });
    }

    document.addEventListener("click", function (ev) {
      var trigger = ev.target && ev.target.closest("[data-replay-trigger]");
      if (!trigger) return;
      ev.preventDefault();
      openModal({
        stockCode: trigger.getAttribute("data-stock-code") || "",
        corpName: trigger.getAttribute("data-corp-name") || "",
        listingDate: trigger.getAttribute("data-listing-date") || "",
        indexUrl: trigger.getAttribute("data-index-url") || ""
      });
    });
  }

  /* ── Reactive Theme Listeners (Light / Dark Instant Redraw) ── */
  function initThemeSync() {
    function redrawAll() {
      activeInstances.forEach(function (inst) {
        if (!inst.destroyed) inst.render();
      });
    }

    global.addEventListener("qti:theme", redrawAll);

    if (typeof MutationObserver !== "undefined") {
      var mo = new MutationObserver(function (mutations) {
        for (var i = 0; i < mutations.length; i++) {
          if (mutations[i].attributeName === "data-theme") {
            redrawAll();
            break;
          }
        }
      });
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    }

    if (global.matchMedia) {
      var mq = global.matchMedia("(prefers-color-scheme: dark)");
      if (mq.addEventListener) mq.addEventListener("change", redrawAll);
      else if (mq.addListener) mq.addListener(redrawAll);
    }
  }

  /* ── Boot ── */
  function boot() {
    initThemeSync();
    initPostMounts();
    initScorecardTriggers();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }

  /* Public API for programmatic mounting & verification */
  global.IpoIntradayReplay = {
    mount: loadAndMountContainer,
    openModal: openModal,
    closeModal: closeModal,
    renderPayload: function (container, payload, opts) {
      if (container._replayWidget) container._replayWidget.destroy();
      container._replayWidget = new ReplayWidget(container, payload, opts || {});
      return container._replayWidget;
    }
  };
})(window);
