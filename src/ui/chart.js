// ============================================================
// WAVEFORM CHART (STACKED + OVERLAY + DIGITAL + SCALE/OFFSET)
// & WINDOW-SCOPED FFT SPECTRUM CHART
// ============================================================

const CHANNEL_PALETTE = [
  '#EAB308', '#06B6D4', '#D946EF', '#2563EB',
  '#8B5CF6', '#10B981', '#EF4444', '#F97316',
  '#14B8A6', '#EC4899', '#6366F1', '#84CC16',
];

function getChColor(n) {
  return CHANNEL_PALETTE[((n || 1) - 1) % CHANNEL_PALETTE.length];
}

function formatAxisNumber(v) {
  const a = Math.abs(v);
  if (a === 0) return '0';
  if (a >= 1000 || a < 0.001) return v.toExponential(2);
  if (a >= 100) return v.toFixed(1);
  if (a >= 10) return v.toFixed(2);
  return v.toFixed(3);
}

class WaveformChart {
  constructor(canvas, channelOrList, isOverlay = false) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.isOverlay = Boolean(isOverlay);
    this.channels = Array.isArray(channelOrList) ? channelOrList : [channelOrList];
    this.channel = this.channels[0];
    this.dpr = window.devicePixelRatio || 1;
    this.zoom = { tStart: 0, tEnd: this.channel ? this.channel.samples.length : 0 };
    this.color = this.channel ? getChColor(this.channel.chNumber) : CHANNEL_PALETTE[0];

    this._lttbCaches = new Map();
    this._lastStatsRange = null;
    this._lastYRange = null;
    this.lockedYRange = null;
    this._abortController = null;

    this._setupCanvas();
    this._bindEvents();
  }

  destroy() {
    if (this._abortController) {
      this._abortController.abort();
      this._abortController = null;
    }
    this._lttbCaches.clear();
    this._lastStatsRange = null;
  }

  invalidateCache() {
    this._lttbCaches.clear();
    this._lastStatsRange = null;
  }

  _setupCanvas() {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const rect = parent.getBoundingClientRect();
    const padY = 12;
    const cssW = Math.max(1, Math.round(rect.width - 20));
    const cssH = Math.max(1, Math.round(rect.height - padY));
    const dpr = window.devicePixelRatio || 1;
    if (this.width === cssW && this.height === cssH && this.dpr === dpr) return;
    this.dpr = dpr;
    this.canvas.width = Math.round(cssW * dpr);
    this.canvas.height = Math.round(cssH * dpr);
    this.canvas.style.width = cssW + 'px';
    this.canvas.style.height = cssH + 'px';
    this.width = cssW;
    this.height = cssH;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  resize() {
    this.draw();
  }

  _getSampleCount() {
    if (app.waveform) return app.waveform.nSamples;
    return this.channel ? this.channel.samples.length : 0;
  }

  _bindEvents() {
    if (this._abortController) this._abortController.abort();
    this._abortController = new AbortController();
    const { signal } = this._abortController;

    let isDragging = false;
    let dragStart = null;
    let dragZoomStart = null;
    let dragMode = 'pan';
    let boxStartIdx = 0;
    let boxEndIdx = 0;
    if (!app.boxSelect) app.boxSelect = { active: false, startX: 0, endX: 0, startIdx: 0, endIdx: 0 };

    const HANDLE_W = 11;
    const HANDLE_H = 12;
    const padL = 52, padR = 12;

    this.canvas.addEventListener('mousedown', (e) => {
      isDragging = true;
      dragStart = { x: e.clientX, y: e.clientY };
      dragMode = 'pan';
      const n = this._getSampleCount();
      if (n <= 0) return;

      if (app.cursors && app.cursors.enabled) {
        const rect = this.canvas.getBoundingClientRect();
        const localX = e.clientX - rect.left;
        const localY = e.clientY - rect.top;
        if (localY >= 0 && localY <= HANDLE_H + 6) {
          const cw = this.width - padL - padR;
          const span = this.zoom.tEnd - this.zoom.tStart;
          if (cw > 0 && span > 0) {
            const t1X = padL + (app.cursors.t1Idx - this.zoom.tStart) / span * cw;
            const t2X = padL + (app.cursors.t2Idx - this.zoom.tStart) / span * cw;
            if (Math.abs(localX - t1X) <= HANDLE_W / 2 + 4) dragMode = 't1';
            else if (Math.abs(localX - t2X) <= HANDLE_W / 2 + 4) dragMode = 't2';
          }
        }
      }

      if (e.button === 0 && !e.shiftKey && dragMode === 'pan') {
        dragMode = 'box';
        const rect = this.canvas.getBoundingClientRect();
        const localX = e.clientX - rect.left;
        const cw = this.width - padL - padR;
        const frac = Math.max(0, Math.min(1, (localX - padL) / cw));
        const i0 = Math.max(0, Math.floor(this.zoom.tStart));
        const i1 = Math.min(n, Math.ceil(this.zoom.tEnd));
        const idx = Math.round(i0 + frac * (i1 - i0));
        boxStartIdx = idx;
        boxEndIdx = idx;
        app.boxSelect.active = true;
        app.boxSelect.startIdx = idx;
        app.boxSelect.endIdx = idx;
        app.boxSelect.startX = localX;
        app.boxSelect.endX = localX;
        app.boxSelect.mode = 'measure';
        document.body.style.cursor = 'col-resize';
      } else if (e.button === 2 && dragMode === 'pan') {
        dragMode = 'zoombox';
        const rect = this.canvas.getBoundingClientRect();
        const localX = e.clientX - rect.left;
        const cw = this.width - padL - padR;
        const frac = Math.max(0, Math.min(1, (localX - padL) / cw));
        const i0 = Math.max(0, Math.floor(this.zoom.tStart));
        const i1 = Math.min(n, Math.ceil(this.zoom.tEnd));
        const idx = Math.round(i0 + frac * (i1 - i0));
        boxStartIdx = idx;
        boxEndIdx = idx;
        app.boxSelect.active = true;
        app.boxSelect.startIdx = idx;
        app.boxSelect.endIdx = idx;
        app.boxSelect.startX = localX;
        app.boxSelect.endX = localX;
        app.boxSelect.mode = 'zoom';
        document.body.style.cursor = 'col-resize';
      }

      dragZoomStart = { ...getCurrentGlobalZoom(this.zoom) };
    }, { signal });

    window.addEventListener('mousemove', (e) => {
      if (!isDragging) return;
      const n = this._getSampleCount();
      if (n <= 0) return;

      if (dragMode === 'box' || dragMode === 'zoombox') {
        const rect = this.canvas.getBoundingClientRect();
        const localX = e.clientX - rect.left;
        const cw = this.width - padL - padR;
        const frac = Math.max(0, Math.min(1, (localX - padL) / cw));
        const i0 = Math.max(0, Math.floor(this.zoom.tStart));
        const i1 = Math.min(n, Math.ceil(this.zoom.tEnd));
        boxEndIdx = Math.round(i0 + frac * (i1 - i0));
        app.boxSelect.endIdx = boxEndIdx;
        app.boxSelect.endX = localX;
        drawAllCharts();
      } else if (dragMode === 'pan') {
        const dx = e.clientX - dragStart.x;
        const plotW = Math.max(1, this.width - padL - padR);
        const frac = -dx / plotW;
        const span = dragZoomStart.tEnd - dragZoomStart.tStart;
        const maxStart = Math.max(0, n - span);
        const newStart = Math.max(0, Math.min(maxStart, dragZoomStart.tStart + frac * span));
        const newEnd = Math.min(n, newStart + span);
        if (app.waveform) syncGlobalZoom(newStart, newEnd);
      } else {
        const rect = this.canvas.getBoundingClientRect();
        const localX = e.clientX - rect.left;
        const cw = this.width - padL - padR;
        const frac = Math.max(0, Math.min(1, (localX - padL) / cw));
        const i0 = Math.max(0, Math.floor(this.zoom.tStart));
        const i1 = Math.min(n, Math.ceil(this.zoom.tEnd));
        const newIdx = Math.round(i0 + frac * (i1 - i0));
        if (dragMode === 't1') app.cursors.t1Idx = newIdx;
        else if (dragMode === 't2') app.cursors.t2Idx = newIdx;
        drawAllCharts();
        updateCursorReadout();
      }
    }, { signal });

    window.addEventListener('mouseup', () => {
      if (!isDragging) return;
      if (dragMode === 'box') {
        app.boxSelect.active = false;
        document.body.style.cursor = '';
        const idx1 = Math.min(boxStartIdx, boxEndIdx);
        const idx2 = Math.max(boxStartIdx, boxEndIdx);
        if (idx2 - idx1 > 2) {
          if (!app.cursors.enabled) {
            app.cursors.enabled = true;
            const btn = $('btnToggleCursors');
            if (btn) { btn.classList.add('active'); btn.textContent = '关闭光标'; }
            const cr = $('cursorReadout');
            if (cr) cr.style.display = 'block';
          }
          app.cursors.t1Idx = idx1;
          app.cursors.t2Idx = idx2;
          updateCursorReadout();
        }
        drawAllCharts();
      } else if (dragMode === 'zoombox') {
        app.boxSelect.active = false;
        document.body.style.cursor = '';
        const idx1 = Math.min(boxStartIdx, boxEndIdx);
        const idx2 = Math.max(boxStartIdx, boxEndIdx);
        if (idx2 - idx1 > 2 && app.waveform) {
          syncGlobalZoom(idx1, idx2);
          const fb = $('btnFullZoom');
          if (fb) fb.classList.remove('active');
        } else {
          drawAllCharts();
        }
      }
      isDragging = false;
      dragMode = 'pan';
    }, { signal });

    this.canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const n = this._getSampleCount();
      if (n <= 0) return;
      const factor = e.deltaY > 0 ? 1.2 : 1 / 1.2;
      const z = getCurrentGlobalZoom(this.zoom);
      const rect = this.canvas.getBoundingClientRect();
      const plotW = Math.max(1, this.width - padL - padR);
      const anchorFrac = Math.max(0, Math.min(1, (e.clientX - rect.left - padL) / plotW));
      const curSpan = z.tEnd - z.tStart;
      const newSpan = Math.max(16, Math.min(n, curSpan * factor));
      const anchorIdx = z.tStart + anchorFrac * curSpan;
      let newStart = anchorIdx - anchorFrac * newSpan;
      let newEnd = newStart + newSpan;
      if (newStart < 0) {
        newStart = 0;
        newEnd = Math.min(n, newSpan);
      } else if (newEnd > n) {
        newEnd = n;
        newStart = Math.max(0, n - newSpan);
      }
      if (app.waveform) syncGlobalZoom(newStart, newEnd);
    }, { passive: false, signal });

    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });
  }

  setZoom(tStart, tEnd) {
    this.zoom.tStart = tStart;
    this.zoom.tEnd = tEnd;
    this.draw();
  }

  _getDownsampled(ch, i0, i1, targetPoints) {
    const key = ch.chNumber;
    const scale = Number.isFinite(ch.scale) ? ch.scale : 1;
    const offset = Number.isFinite(ch.offset) ? ch.offset : 0;
    const cache = this._lttbCaches.get(key);
    if (cache && cache.i0 === i0 && cache.i1 === i1 && cache.targetPoints === targetPoints &&
        cache.scale === scale && cache.offset === offset) {
      return cache;
    }
    const slice = ch.samples.subarray(i0, i1);
    const [xs, rawYs] = ch.kind === 'digital'
      ? digitalDownsample(slice, targetPoints)
      : lttb(slice, targetPoints);

    let ys = rawYs;
    if (scale !== 1 || offset !== 0) {
      ys = new Float32Array(rawYs.length);
      for (let i = 0; i < rawYs.length; i++) {
        ys[i] = Number.isFinite(rawYs[i]) ? (rawYs[i] * scale + offset) : NaN;
      }
    }

    let yMin = Infinity, yMax = -Infinity;
    for (let i = 0; i < ys.length; i++) {
      if (Number.isFinite(ys[i])) {
        if (ys[i] < yMin) yMin = ys[i];
        if (ys[i] > yMax) yMax = ys[i];
      }
    }
    if (!Number.isFinite(yMin)) { yMin = -1; yMax = 1; }
    else if (yMin === yMax) { yMin -= 1; yMax += 1; }

    const entry = { i0, i1, targetPoints, scale, offset, xs, ys, yMin, yMax };
    this._lttbCaches.set(key, entry);
    return entry;
  }

  draw() {
    this._setupCanvas();
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    ctx.clearRect(0, 0, w, h);

    const activeChannels = this.isOverlay
      ? (app.waveform ? app.waveform.channels.filter(c => c.enabled) : [])
      : (this.channel ? [this.channel] : []);
    if (activeChannels.length === 0) return;

    const n = this._getSampleCount();
    const i0 = Math.max(0, Math.floor(this.zoom.tStart));
    const i1 = Math.min(n, Math.ceil(this.zoom.tEnd));
    if (i1 <= i0) return;

    const sliceLen = i1 - i0;
    const targetPoints = Math.min(sliceLen, Math.max(200, Math.floor(w * 1.5)));

    let yMin = Infinity, yMax = -Infinity;
    const series = [];
    for (const ch of activeChannels) {
      const ds = this._getDownsampled(ch, i0, i1, targetPoints);
      series.push({ ch, ds });
      if (ds.yMin < yMin) yMin = ds.yMin;
      if (ds.yMax > yMax) yMax = ds.yMax;
    }
    if (!Number.isFinite(yMin)) return;
    if (yMin === yMax) { yMin -= 1; yMax += 1; }

    this._lastYRange = { yMin, yMax };
    if (app.yLocked && this.lockedYRange) {
      yMin = this.lockedYRange.yMin;
      yMax = this.lockedYRange.yMax;
    }

    const yPad = (yMax - yMin) * 0.08;
    yMin -= yPad;
    yMax += yPad;

    const isLastVisible = this.isOverlay || (() => {
      if (!app.waveform) return true;
      const chs = app.waveform.channels;
      for (let k = chs.length - 1; k >= 0; k--) {
        if (chs[k].enabled) return chs[k].chNumber === this.channel.chNumber;
      }
      return true;
    })();

    const padL = 52, padR = 12, padT = 8;
    const padB = isLastVisible ? 18 : 6;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    if (plotW <= 4 || plotH <= 4) return;

    // Grid
    ctx.strokeStyle = '#f1f1f4';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i <= 4; i++) {
      const y = padT + (plotH * i / 4);
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
    }
    for (let i = 0; i <= 10; i++) {
      const x = padL + (plotW * i / 10);
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
    }
    ctx.stroke();

    // Y-axis labels
    ctx.fillStyle = '#a1a1aa';
    ctx.font = '10px JetBrains Mono, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillText(formatAxisNumber(yMax), padL - 5, padT + 2);
    ctx.textBaseline = 'middle';
    ctx.fillText(formatAxisNumber((yMin + yMax) / 2), padL - 5, padT + plotH / 2);
    ctx.textBaseline = 'bottom';
    ctx.fillText(formatAxisNumber(yMin), padL - 5, padT + plotH - 2);

    // X-axis time labels on bottom chart
    if (isLastVisible) {
      const dt = activeChannels[0].sampleInterval;
      const tSpan = (i1 - i0) * dt;
      const isAbs = app.timeAxisMode === 'absolute';
      const baseT = isAbs ? ((app.waveform ? app.waveform.tOrigin : 0) + i0 * dt) : 0;
      const refSec = isAbs ? Math.max(Math.abs(baseT), Math.abs(baseT + tSpan), tSpan) : tSpan;
      const fmtT = makeTimeFormatter(refSec, tSpan / 4, 0, isAbs);
      ctx.textBaseline = 'top';
      for (let i = 0; i <= 4; i++) {
        const t = baseT + (tSpan * i / 4);
        const x = padL + (plotW * i / 4);
        ctx.textAlign = i === 0 ? 'left' : (i === 4 ? 'right' : 'center');
        ctx.fillText(fmtT(t), x, padT + plotH + 4);
      }
    }

    const xScale = plotW / sliceLen;
    const yScale = plotH / (yMax - yMin);

    // Zero line
    if (yMin < 0 && yMax > 0) {
      ctx.strokeStyle = 'rgba(0,0,0,0.12)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      const y0 = padT + (yMax - 0) * yScale;
      ctx.moveTo(padL, y0);
      ctx.lineTo(padL + plotW, y0);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Plot each channel trace
    for (const { ch, ds } of series) {
      const { xs, ys } = ds;
      ctx.strokeStyle = getChColor(ch.chNumber);
      ctx.lineWidth = this.isOverlay ? 1.35 : 1.25;
      ctx.beginPath();

      const isDigital = ch.kind === 'digital';
      let started = false;
      let prevPy = 0;
      for (let i = 0; i < xs.length; i++) {
        const yVal = ys[i];
        if (!Number.isFinite(yVal)) {
          started = false;
          continue;
        }
        const px = padL + xs[i] * xScale;
        const py = padT + (yMax - yVal) * yScale;
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else if (isDigital) {
          ctx.lineTo(px, prevPy);
          ctx.lineTo(px, py);
        } else {
          ctx.lineTo(px, py);
        }
        prevPy = py;
      }
      ctx.stroke();
    }

    // Channel badge in top-left of plot
    if (!this.isOverlay && this.channel) {
      const ch = this.channel;
      const scaleTag = (ch.scale !== 1 || ch.offset !== 0)
        ? ` ×${ch.scale}${ch.offset ? (ch.offset > 0 ? `+${ch.offset}` : ch.offset) : ''}`
        : '';
      const unitTag = ch.unit ? ` [${ch.unit}]` : '';
      const badgeText = `${ch.name}${unitTag}${scaleTag}`;
      ctx.font = '600 10px JetBrains Mono, monospace';
      const tw = ctx.measureText(badgeText).width;
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.fillRect(padL + 4, padT + 2, tw + 16, 16);
      ctx.fillStyle = getChColor(ch.chNumber);
      ctx.fillRect(padL + 6, padT + 5, 4, 10);
      ctx.fillStyle = '#3f3f46';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(badgeText, padL + 14, padT + 10);
    }

    // Cursor overlay
    if (app.cursors && app.cursors.enabled) {
      drawCursorOverlay(ctx, activeChannels, i0, i1, padL, padT, plotW, plotH, yMin, yMax);
    }

    // Live box selection
    if (app.boxSelect && app.boxSelect.active) {
      const span = i1 - i0;
      if (span > 0) {
        const bxScale = plotW / span;
        const x1 = padL + (Math.min(app.boxSelect.startIdx, app.boxSelect.endIdx) - i0) * bxScale;
        const x2 = padL + (Math.max(app.boxSelect.startIdx, app.boxSelect.endIdx) - i0) * bxScale;
        const cx1 = Math.max(padL, x1);
        const cx2 = Math.min(padL + plotW, x2);
        if (cx2 > cx1) {
          const isZoom = app.boxSelect.mode === 'zoom';
          ctx.fillStyle = isZoom ? 'rgba(34, 197, 94, 0.12)' : 'rgba(59, 130, 246, 0.12)';
          ctx.fillRect(cx1, padT, cx2 - cx1, plotH);
          ctx.strokeStyle = isZoom ? '#22c55e' : '#3b82f6';
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 2]);
          ctx.beginPath();
          ctx.moveTo(cx1, padT); ctx.lineTo(cx1, padT + plotH);
          ctx.moveTo(cx2, padT); ctx.lineTo(cx2, padT + plotH);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }
    }

    // Update visible-window stats
    if (!this._lastStatsRange || this._lastStatsRange.i0 !== i0 || this._lastStatsRange.i1 !== i1) {
      this._lastStatsRange = { i0, i1 };
      for (const ch of activeChannels) updateStatsPanel(ch, i0, i1);
    }
    if (app.cursors && app.cursors.enabled) updateCursorReadout();
  }
}

function drawCursorOverlay(ctx, channels, i0, i1, padL, padT, plotW, plotH, yMin, yMax) {
  const span = i1 - i0;
  if (span <= 0) return;
  const xScale = plotW / span;
  const yScale = plotH / (yMax - yMin);
  const chList = Array.isArray(channels) ? channels : [channels];

  function renderCursor(idx, label, color) {
    const offset = idx - i0;
    if (offset < 0 || offset > span) return;
    const x = padL + offset * xScale;

    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(x, padT);
    ctx.lineTo(x, padT + plotH);
    ctx.stroke();
    ctx.setLineDash([]);

    const handleW = 11, handleH = 12;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(x - handleW / 2, padT);
    ctx.lineTo(x + handleW / 2, padT);
    ctx.lineTo(x, padT + handleH);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.font = '600 9px JetBrains Mono, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x, padT + handleH / 2);

    // Draw markers for channels (in overlay mode draw dot only; in single-channel draw pill)
    const samplePos = i0 + Math.round(offset);
    for (const ch of chList) {
      if (samplePos < 0 || samplePos >= ch.samples.length) continue;
      const v = getChannelDisplayValue(ch, samplePos);
      if (!Number.isFinite(v)) continue;
      const y = padT + (yMax - v) * yScale;
      ctx.fillStyle = chList.length > 1 ? getChColor(ch.chNumber) : color;
      ctx.beginPath();
      ctx.arc(x, y, 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      if (chList.length === 1) {
        const txt = (v >= 0 ? '+' : '') + formatAxisNumber(v);
        ctx.font = '10px JetBrains Mono, monospace';
        const pillW = ctx.measureText(txt).width + 8;
        const pillH = 14;
        let pillY = y - pillH - 6;
        if (pillY < padT) pillY = y + 6;
        let pillX = Math.max(padL, Math.min(padL + plotW - pillW, x - pillW / 2));
        ctx.fillStyle = color;
        ctx.fillRect(pillX, pillY, pillW, pillH);
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(txt, pillX + pillW / 2, pillY + pillH / 2);
      }
    }
    ctx.restore();
  }

  renderCursor(app.cursors.t1Idx, 'T1', '#3b82f6');
  renderCursor(app.cursors.t2Idx, 'T2', '#f59e0b');
}

// ============================================================
// WINDOW-SCOPED FFT SPECTRUM CHART
// ============================================================
class FFTChart {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.dpr = window.devicePixelRatio || 1;
    this.width = 0;
    this.height = 0;
  }

  _setupCanvas() {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const rect = parent.getBoundingClientRect();
    const cssW = Math.max(1, Math.round(rect.width));
    const cssH = Math.max(1, Math.round(rect.height));
    const dpr = window.devicePixelRatio || 1;
    if (this.width === cssW && this.height === cssH && this.dpr === dpr) return;
    this.dpr = dpr;
    this.canvas.width = Math.round(cssW * dpr);
    this.canvas.height = Math.round(cssH * dpr);
    this.canvas.style.width = cssW + 'px';
    this.canvas.style.height = cssH + 'px';
    this.width = cssW;
    this.height = cssH;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  draw(ch, i0, i1, windowType, yMode) {
    this._setupCanvas();
    const ctx = this.ctx;
    const w = this.width, h = this.height;
    ctx.clearRect(0, 0, w, h);
    if (!ch || i1 - i0 < 16) return null;

    const fft = computeWindowFFT(ch.samples, i0, i1, 1 / ch.sampleInterval, {
      window: windowType || 'hann',
      scale: ch.scale,
      offset: ch.offset,
    });
    if (!fft) return null;

    const padL = 52, padR = 14, padT = 8, padB = 18;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    if (plotW <= 10 || plotH <= 10) return fft;

    const isDb = yMode !== 'linear';
    const vals = isDb ? fft.magDb : fft.magLin;
    let yMin, yMax;
    if (isDb) {
      yMax = Math.ceil(Math.max(fft.peakDb + 6, -20) / 10) * 10;
      yMin = yMax - 100;
    } else {
      yMin = 0;
      yMax = Math.max(fft.peakMag * 1.15, 1e-6);
    }

    // Grid
    ctx.strokeStyle = '#f1f1f4';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i <= 4; i++) {
      const y = padT + (plotH * i / 4);
      ctx.moveTo(padL, y); ctx.lineTo(padL + plotW, y);
    }
    for (let i = 0; i <= 5; i++) {
      const x = padL + (plotW * i / 5);
      ctx.moveTo(x, padT); ctx.lineTo(x, padT + plotH);
    }
    ctx.stroke();

    // Y labels
    ctx.fillStyle = '#a1a1aa';
    ctx.font = '10px JetBrains Mono, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillText(isDb ? `${yMax.toFixed(0)} dB` : formatAxisNumber(yMax), padL - 5, padT);
    ctx.textBaseline = 'middle';
    ctx.fillText(isDb ? `${((yMin + yMax) / 2).toFixed(0)} dB` : formatAxisNumber(yMax / 2), padL - 5, padT + plotH / 2);
    ctx.textBaseline = 'bottom';
    ctx.fillText(isDb ? `${yMin.toFixed(0)} dB` : '0', padL - 5, padT + plotH);

    // X frequency labels
    ctx.textBaseline = 'top';
    for (let i = 0; i <= 5; i++) {
      const f = (fft.nyquist * i) / 5;
      const x = padL + (plotW * i / 5);
      ctx.textAlign = i === 0 ? 'left' : (i === 5 ? 'right' : 'center');
      ctx.fillText(i === 0 ? '0 Hz' : formatFreq(f), x, padT + plotH + 4);
    }

    // Spectrum curve (max-bucket downsampling across pixels so peaks are never missed)
    const bins = vals.length;
    const color = getChColor(ch.chNumber);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    const pxCount = Math.max(1, Math.floor(plotW));
    for (let px = 0; px < pxCount; px++) {
      const b0 = Math.floor((px * bins) / pxCount);
      const b1 = Math.max(b0 + 1, Math.floor(((px + 1) * bins) / pxCount));
      let mx = -Infinity;
      for (let b = b0; b < b1 && b < bins; b++) {
        if (vals[b] > mx) mx = vals[b];
      }
      const clamped = Math.max(yMin, Math.min(yMax, mx));
      const x = padL + px;
      const y = padT + ((yMax - clamped) / (yMax - yMin)) * plotH;
      if (px === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Peak marker dot
    if (fft.peakFreq > 0 && fft.nyquist > 0) {
      const peakX = padL + (fft.peakFreq / fft.nyquist) * plotW;
      const peakVal = Math.max(yMin, Math.min(yMax, isDb ? fft.peakDb : fft.peakMag));
      const peakY = padT + ((yMax - peakVal) / (yMax - yMin)) * plotH;
      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.arc(peakX, peakY, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }

    return fft;
  }
}

function updateStatsPanel(ch, i0, i1) {
  const row = document.querySelector(`#statsTbody tr[data-ch="${ch.chNumber}"]`);
  if (!row) return;
  const samples = ch.samples;
  const scale = Number.isFinite(ch.scale) ? ch.scale : 1;
  const offset = Number.isFinite(ch.offset) ? ch.offset : 0;
  let sum = 0, sumSq = 0, n = 0, mn = Infinity, mx = -Infinity;
  for (let i = i0; i < i1; i++) {
    const raw = samples[i];
    if (Number.isFinite(raw)) {
      const v = raw * scale + offset;
      if (v < mn) mn = v;
      if (v > mx) mx = v;
      sum += v;
      sumSq += v * v;
      n++;
    }
  }
  const minEl = row.querySelector('.s-min');
  const maxEl = row.querySelector('.s-max');
  const p2pEl = row.querySelector('.s-p2p');
  const meanEl = row.querySelector('.s-mean');
  const stdEl = row.querySelector('.s-std');
  if (n > 0) {
    const mean = sum / n;
    const std = Math.sqrt(Math.max(0, sumSq / n - mean * mean));
    const p2p = mx - mn;
    minEl.textContent = formatAxisNumber(mn);
    maxEl.textContent = formatAxisNumber(mx);
    p2pEl.textContent = formatAxisNumber(p2p);
    meanEl.textContent = formatAxisNumber(mean);
    stdEl.textContent = formatAxisNumber(std);
    [minEl, maxEl, p2pEl, meanEl, stdEl].forEach(el => el.classList.remove('s-empty'));
  } else {
    [minEl, maxEl, p2pEl, meanEl, stdEl].forEach(el => {
      el.textContent = '-';
      el.classList.add('s-empty');
    });
  }
}

function formatTime(t) {
  if (t === 0) return '0 s';
  const sign = t < 0 ? '-' : '';
  const a = Math.abs(t);
  if (a < 1e-6) return sign + (a * 1e9).toFixed(1) + ' ns';
  if (a < 1e-3) return sign + (a * 1e6).toFixed(2) + ' µs';
  if (a < 1) return sign + (a * 1e3).toFixed(2) + ' ms';
  if (a < 60) return sign + a.toFixed(3) + ' s';
  return sign + (a / 60).toFixed(2) + ' min';
}

function makeTimeFormatter(refSec, stepSec, minDecimals, allowNegative) {
  const a = Math.abs(refSec);
  let div, suffix;
  if (a < 1e-6)      { div = 1e-9; suffix = ' ns'; }
  else if (a < 1e-3) { div = 1e-6; suffix = ' µs'; }
  else if (a < 1)    { div = 1e-3; suffix = ' ms'; }
  else if (a < 60)   { div = 1;    suffix = ' s';  }
  else               { div = 60;   suffix = ' min'; }

  let d = 0;
  const stepInUnit = Math.abs(stepSec) / div;
  if (stepInUnit > 0 && stepInUnit < 2) {
    d = Math.ceil(-Math.log10(stepInUnit / 2));
  }
  d = Math.max(minDecimals || 0, Math.min(6, d));
  return function (v) {
    if (!allowNegative && !(v > 0)) return '0' + suffix;
    const scaled = v / div;
    if (Math.abs(scaled) < 1e-12) return '0' + suffix;
    return scaled.toFixed(d) + suffix;
  };
}
