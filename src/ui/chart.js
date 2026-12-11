// ============================================================
// WAVEFORM CHART (STACKED + OVERLAY + NORMALIZED + DIGITAL +
// DARK THEME + SEARCH/MARKERS/PROTOCOL OVERLAYS) & FFT CHART
// ============================================================

const LIGHT_PALETTE = [
  '#D97706', '#0891B2', '#C026D3', '#2563EB',
  '#7C3AED', '#059669', '#DC2626', '#EA580C',
  '#0D9488', '#DB2777', '#4F46E5', '#65A30D',
];

const DARK_PALETTE = [
  '#FFE600', '#00F0FF', '#FF4DFF', '#38BDF8',
  '#A78BFA', '#34D399', '#FB7185', '#FB923C',
  '#2DD4BF', '#F472B6', '#818CF8', '#A3E635',
];

function isDarkTheme() {
  return document.documentElement.getAttribute('data-theme') === 'dark';
}

function getChColor(n) {
  const pal = isDarkTheme() ? DARK_PALETTE : LIGHT_PALETTE;
  return pal[((n || 1) - 1) % pal.length];
}

function getChartTheme() {
  if (isDarkTheme()) {
    return {
      grid: '#1c2433',
      axisText: '#94a3b8',
      zeroLine: 'rgba(255,255,255,0.18)',
      badgeBg: 'rgba(13,17,23,0.88)',
      badgeText: '#e6edf3',
      bubbleBg: 'rgba(56, 189, 248, 0.22)',
      bubbleStroke: '#38bdf8',
      bubbleErrBg: 'rgba(239, 68, 68, 0.25)',
      bubbleErrStroke: '#f87171',
      bubbleText: '#f8fafc',
    };
  }
  return {
    grid: '#f1f1f4',
    axisText: '#a1a1aa',
    zeroLine: 'rgba(0,0,0,0.12)',
    badgeBg: 'rgba(255,255,255,0.88)',
    badgeText: '#3f3f46',
    bubbleBg: 'rgba(59, 130, 246, 0.14)',
    bubbleStroke: '#2563eb',
    bubbleErrBg: 'rgba(239, 68, 68, 0.14)',
    bubbleErrStroke: '#dc2626',
    bubbleText: '#1e293b',
  };
}

function formatAxisNumber(v) {
  if (!Number.isFinite(v)) return '-';
  const a = Math.abs(v);
  if (a === 0) return '0';
  if (a >= 1000 || a < 0.001) return v.toExponential(2);
  if (a >= 100) return v.toFixed(1);
  if (a >= 10) return v.toFixed(2);
  return v.toFixed(3);
}

let _hoverRafId = 0;
function scheduleHoverRedraw() {
  if (_hoverRafId) return;
  _hoverRafId = requestAnimationFrame(() => {
    _hoverRafId = 0;
    if (typeof drawAllCharts === 'function') drawAllCharts();
  });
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
    const padX = rect.width < 460 ? 12 : 20;
    const padY = rect.width < 460 ? 8 : 12;
    const cssW = Math.max(1, Math.round(rect.width - padX));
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
    let dragMarkerRef = null;
    let boxStartIdx = 0;
    let boxEndIdx = 0;
    if (!app.boxSelect) app.boxSelect = { active: false, startX: 0, endX: 0, startIdx: 0, endIdx: 0 };

    const HANDLE_W = 11;
    const HANDLE_H = 12;
    const LINE_HIT_PX = 6;
    const padL = 52, padR = 12;
    const getPadL = () => (this.width < 460 ? 40 : padL);
    const getPadR = () => (this.width < 460 ? 8 : padR);

    const xToSampleIdx = (localX, n) => {
      const pL = getPadL(), pR = getPadR();
      const cw = Math.max(1, this.width - pL - pR);
      const frac = Math.max(0, Math.min(1, (localX - pL) / cw));
      const i0 = Math.max(0, Math.floor(this.zoom.tStart));
      const i1 = Math.min(n, Math.ceil(this.zoom.tEnd));
      return Math.round(i0 + frac * (i1 - i0));
    };

    const snapIdxToEdge = (rawIdx, n) => {
      const ch = this.channel || (this.channels && this.channels[0]);
      if (!ch || !ch.samples || n < 3) return { idx: rawIdx, snapped: false };
      const span = Math.max(1, this.zoom.tEnd - this.zoom.tStart);
      const cw = Math.max(1, this.width - getPadL() - getPadR());
      const pxRadius = Math.max(2, Math.min(512, Math.ceil((20 / cw) * span)));
      const lo = Math.max(1, rawIdx - pxRadius);
      const hi = Math.min(n - 1, rawIdx + pxRadius);
      const thr = (ch.min + ch.max) * 0.5;
      const samples = ch.samples;
      let bestIdx = -1;
      let bestDist = Infinity;
      for (let i = lo; i <= hi; i++) {
        const a = samples[i - 1], b = samples[i];
        if ((a < thr && b >= thr) || (a >= thr && b < thr)) {
          const d = Math.abs(i - rawIdx);
          if (d < bestDist) { bestDist = d; bestIdx = i; }
        }
      }
      return bestIdx >= 0 ? { idx: bestIdx, snapped: true } : { idx: rawIdx, snapped: false };
    };

    const resolveIdx = (localX, n, ctrlKey) => {
      const raw = xToSampleIdx(localX, n);
      return ctrlKey ? snapIdxToEdge(raw, n) : { idx: raw, snapped: false };
    };

    const getMarkerTagRect = (mk, pL, cw, span) => {
      const mx = pL + (mk.idx - this.zoom.tStart) / span * cw;
      this.ctx.save();
      this.ctx.font = '600 9px JetBrains Mono, monospace';
      const tw = this.ctx.measureText(mk.label).width;
      this.ctx.restore();
      const pw = Math.max(20, tw + 8);
      const pxBox = Math.min(pL + cw - pw, Math.max(pL, mx));
      return { mx, x: pxBox, y: 22, w: pw, h: 13 };
    };

    const hitTestMarkerTag = (localX, localY) => {
      if (!app.markers || app.markers.length === 0) return null;
      const pL = getPadL(), pR = getPadR();
      const cw = this.width - pL - pR;
      const span = this.zoom.tEnd - this.zoom.tStart;
      if (cw <= 0 || span <= 0) return null;
      // Search top-most (last drawn) first
      for (let i = app.markers.length - 1; i >= 0; i--) {
        const mk = app.markers[i];
        if (mk.idx < this.zoom.tStart || mk.idx > this.zoom.tEnd) continue;
        const r = getMarkerTagRect(mk, pL, cw, span);
        if (localX >= r.x - 3 && localX <= r.x + r.w + 3 && localY >= r.y - 3 && localY <= r.y + r.h + 3) {
          return mk;
        }
      }
      return null;
    };

    const hitTestOverlay = (localX, localY) => {
      const pL = getPadL(), pR = getPadR();
      const cw = this.width - pL - pR;
      const span = this.zoom.tEnd - this.zoom.tStart;
      if (cw <= 0 || span <= 0) return null;
      if (localY < 0 || localY > this.height) return null;

      // 1. T1 / T2 cursor vertical lines (full height) + top triangle handles
      if (app.cursors && app.cursors.enabled) {
        const tol = (localY <= HANDLE_H + 8) ? (HANDLE_W / 2 + 5) : LINE_HIT_PX;
        const t1X = pL + (app.cursors.t1Idx - this.zoom.tStart) / span * cw;
        const t2X = pL + (app.cursors.t2Idx - this.zoom.tStart) / span * cw;
        const d1 = (app.cursors.t1Idx >= this.zoom.tStart && app.cursors.t1Idx <= this.zoom.tEnd) ? Math.abs(localX - t1X) : Infinity;
        const d2 = (app.cursors.t2Idx >= this.zoom.tStart && app.cursors.t2Idx <= this.zoom.tEnd) ? Math.abs(localX - t2X) : Infinity;
        if (d1 <= tol || d2 <= tol) {
          return d1 <= d2 ? { type: 't1' } : { type: 't2' };
        }
      }

      // 2. Existing bookmark vertical lines (full height) + top tag pills
      if (app.markers && app.markers.length > 0) {
        const tagMk = hitTestMarkerTag(localX, localY);
        if (tagMk) return { type: 'marker', marker: tagMk };
        let bestMk = null;
        let bestDist = Infinity;
        for (const mk of app.markers) {
          if (mk.idx < this.zoom.tStart || mk.idx > this.zoom.tEnd) continue;
          const mx = pL + (mk.idx - this.zoom.tStart) / span * cw;
          const distLine = Math.abs(localX - mx);
          if (distLine <= LINE_HIT_PX && distLine < bestDist) {
            bestDist = distLine;
            bestMk = mk;
          }
        }
        if (bestMk) return { type: 'marker', marker: bestMk };
      }

      return null;
    };

    this.canvas.addEventListener('mousedown', (e) => {
      const n = this._getSampleCount();
      if (n <= 0) return;

      const rect = this.canvas.getBoundingClientRect();
      const localX = e.clientX - rect.left;
      const localY = e.clientY - rect.top;

      // 0. Right-click on a bookmark tag pill: quick-delete bookmark
      if (e.button === 2) {
        const tagMk = hitTestMarkerTag(localX, localY);
        if (tagMk && typeof deleteMarkerById === 'function') {
          e.preventDefault();
          this.canvas.style.cursor = '';
          deleteMarkerById(tagMk.id);
          return;
        }
      }

      // 1 & 2. Check T1 / T2 cursor lines and bookmark lines at any height (draggable in any mode)
      dragMode = null;
      dragMarkerRef = null;
      if (e.button === 0) {
        const hit = hitTestOverlay(localX, localY);
        if (hit) {
          if (hit.type === 't1' || hit.type === 't2') {
            dragMode = hit.type;
          } else if (hit.type === 'marker') {
            dragMode = 'marker-drag';
            dragMarkerRef = hit.marker;
          }
          if (app.hoverPreview) app.hoverPreview.active = false;
          document.body.style.cursor = 'ew-resize';
        }
      }

      // 3. Alt+Left-click or Marker mode: place bookmark directly where clicked
      if (!dragMode && e.button === 0 && (e.altKey || app.interactMode === 'marker')) {
        const { idx } = resolveIdx(localX, n, e.ctrlKey);
        if (typeof placeMarkerAtIndex === 'function') placeMarkerAtIndex(idx);
        return;
      }

      // 4. Right-drag or Shift+Left-drag: box zoom
      if (!dragMode && (e.button === 2 || (e.button === 0 && e.shiftKey))) {
        dragMode = 'zoombox';
        const idx = xToSampleIdx(localX, n);
        boxStartIdx = idx;
        boxEndIdx = idx;
        app.boxSelect = { active: true, startIdx: idx, endIdx: idx, startX: localX, endX: localX, mode: 'zoom' };
        if (app.hoverPreview) app.hoverPreview.active = false;
        document.body.style.cursor = 'col-resize';
      } else if (!dragMode && e.button === 0 && app.interactMode === 'cursor') {
        // 5. Cursor mode: left-drag sets T1/T2 cursors (single-click places/moves nearest cursor)
        dragMode = 'box';
        const { idx } = resolveIdx(localX, n, e.ctrlKey);
        boxStartIdx = idx;
        boxEndIdx = idx;
        app.boxSelect = { active: true, startIdx: idx, endIdx: idx, startX: localX, endX: localX, mode: 'measure' };
        if (app.hoverPreview) app.hoverPreview.active = false;
        document.body.style.cursor = 'col-resize';
      } else if (!dragMode && (e.button === 0 || e.button === 1)) {
        // 6. Default Pan mode (or middle button in any mode): smooth horizontal pan
        dragMode = 'pan';
        if (app.hoverPreview) app.hoverPreview.active = false;
        document.body.style.cursor = 'grabbing';
      }

      if (!dragMode) return;
      isDragging = true;
      dragStart = { x: e.clientX, y: e.clientY };
      dragZoomStart = { ...getCurrentGlobalZoom(this.zoom) };
    }, { signal });

    // Hover preview & full-height cursor/bookmark line hover detection
    this.canvas.addEventListener('mousemove', (e) => {
      if (isDragging) return;
      const n = this._getSampleCount();
      if (n <= 0) return;

      const rect = this.canvas.getBoundingClientRect();
      const localX = e.clientX - rect.left;
      const localY = e.clientY - rect.top;
      const pL = getPadL(), pR = getPadR();
      const cw = this.width - pL - pR;

      if (!app.hoverPreview) app.hoverPreview = { active: false, idx: 0, hoverTarget: null };

      const hit = hitTestOverlay(localX, localY);
      if (hit) {
        this.canvas.style.cursor = 'ew-resize';
        const nextTarget = hit.type === 'marker' ? ('marker:' + hit.marker.id) : hit.type;
        if (app.hoverPreview.active || app.hoverPreview.hoverTarget !== nextTarget) {
          app.hoverPreview.active = false;
          app.hoverPreview.hoverTarget = nextTarget;
          scheduleHoverRedraw();
        }
        return;
      }

      this.canvas.style.cursor = '';
      const hadTarget = Boolean(app.hoverPreview.hoverTarget);
      app.hoverPreview.hoverTarget = null;

      if ((app.interactMode === 'marker' || app.interactMode === 'cursor' || e.altKey) && cw > 0 && localX >= pL && localX <= pL + cw) {
        const { idx, snapped } = resolveIdx(localX, n, e.ctrlKey);
        const previewKind = (app.interactMode === 'marker' || e.altKey) ? 'marker' : 'cursor';
        if (!app.hoverPreview.active || app.hoverPreview.idx !== idx || app.hoverPreview.previewKind !== previewKind || app.hoverPreview.snapped !== snapped || hadTarget) {
          app.hoverPreview.active = true;
          app.hoverPreview.idx = idx;
          app.hoverPreview.previewKind = previewKind;
          app.hoverPreview.snapped = snapped;
          scheduleHoverRedraw();
        }
      } else if (app.hoverPreview.active || hadTarget) {
        app.hoverPreview.active = false;
        scheduleHoverRedraw();
      }
    }, { signal });

    this.canvas.addEventListener('mouseleave', () => {
      this.canvas.style.cursor = '';
      if (app.hoverPreview && (app.hoverPreview.active || app.hoverPreview.hoverTarget)) {
        app.hoverPreview.active = false;
        app.hoverPreview.hoverTarget = null;
        scheduleHoverRedraw();
      }
    }, { signal });

    window.addEventListener('mousemove', (e) => {
      if (!isDragging) return;
      const n = this._getSampleCount();
      if (n <= 0) return;

      if (dragMode === 'box' || dragMode === 'zoombox') {
        const rect = this.canvas.getBoundingClientRect();
        const localX = e.clientX - rect.left;
        boxEndIdx = dragMode === 'box' ? resolveIdx(localX, n, e.ctrlKey).idx : xToSampleIdx(localX, n);
        app.boxSelect.endIdx = boxEndIdx;
        app.boxSelect.endX = localX;
        drawAllCharts();
      } else if (dragMode === 'pan') {
        const dx = e.clientX - dragStart.x;
        const plotW = Math.max(1, this.width - getPadL() - getPadR());
        const frac = -dx / plotW;
        const span = dragZoomStart.tEnd - dragZoomStart.tStart;
        const maxStart = Math.max(0, n - span);
        const newStart = Math.max(0, Math.min(maxStart, dragZoomStart.tStart + frac * span));
        const newEnd = Math.min(n, newStart + span);
        if (app.waveform) syncGlobalZoom(newStart, newEnd);
      } else if (dragMode === 'marker-drag' && dragMarkerRef) {
        const rect = this.canvas.getBoundingClientRect();
        dragMarkerRef.idx = resolveIdx(e.clientX - rect.left, n, e.ctrlKey).idx;
        drawAllCharts();
        if (typeof renderMarkersList === 'function') renderMarkersList();
      } else if (dragMode === 't1' || dragMode === 't2') {
        const rect = this.canvas.getBoundingClientRect();
        const newIdx = resolveIdx(e.clientX - rect.left, n, e.ctrlKey).idx;
        if (dragMode === 't1') app.cursors.t1Idx = newIdx;
        else app.cursors.t2Idx = newIdx;
        drawAllCharts();
        updateCursorReadout();
      }
    }, { signal });

    window.addEventListener('mouseup', () => {
      if (!isDragging) return;
      document.body.style.cursor = '';
      if (dragMode === 'box') {
        app.boxSelect.active = false;
        const idx1 = Math.min(boxStartIdx, boxEndIdx);
        const idx2 = Math.max(boxStartIdx, boxEndIdx);
        const n = this._getSampleCount();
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
        } else if (n > 1) {
          // Single-click in Cursor mode: enable cursors or move nearest cursor to click point
          if (!app.cursors.enabled) {
            app.cursors.enabled = true;
            const btn = $('btnToggleCursors');
            if (btn) { btn.classList.add('active'); btn.textContent = '关闭光标'; }
            const cr = $('cursorReadout');
            if (cr) cr.style.display = 'block';
            const span = Math.max(16, this.zoom.tEnd - this.zoom.tStart);
            const delta = Math.max(4, Math.round(span * 0.08));
            app.cursors.t1Idx = boxStartIdx;
            app.cursors.t2Idx = (boxStartIdx + delta < n) ? (boxStartIdx + delta) : Math.max(0, boxStartIdx - delta);
          } else {
            const d1 = Math.abs(boxStartIdx - app.cursors.t1Idx);
            const d2 = Math.abs(boxStartIdx - app.cursors.t2Idx);
            if (d1 <= d2) app.cursors.t1Idx = boxStartIdx;
            else app.cursors.t2Idx = boxStartIdx;
          }
          updateCursorReadout();
        }
        drawAllCharts();
      } else if (dragMode === 'zoombox') {
        app.boxSelect.active = false;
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
      dragMarkerRef = null;
    }, { signal });

    this.canvas.addEventListener('dblclick', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const tagMk = hitTestMarkerTag(e.clientX - rect.left, e.clientY - rect.top);
      if (tagMk && typeof renameMarkerById === 'function') {
        e.preventDefault();
        renameMarkerById(tagMk.id);
        return;
      }
      if (app.waveform) setFullZoom();
    }, { signal });

    this.canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const n = this._getSampleCount();
      if (n <= 0) return;
      const z = getCurrentGlobalZoom(this.zoom);
      const curSpan = z.tEnd - z.tStart;
      const rect = this.canvas.getBoundingClientRect();
      const pL = getPadL();
      const plotW = Math.max(1, this.width - pL - getPadR());

      // Two-finger horizontal trackpad pan (when not pinching with ctrlKey)
      if (!e.ctrlKey && Math.abs(e.deltaX) > Math.abs(e.deltaY) && Math.abs(e.deltaX) > 0) {
        const shiftSamples = (e.deltaX / plotW) * curSpan;
        let newStart = z.tStart + shiftSamples;
        let newEnd = newStart + curSpan;
        if (newStart < 0) { newStart = 0; newEnd = curSpan; }
        else if (newEnd > n) { newEnd = n; newStart = Math.max(0, n - curSpan); }
        if (app.waveform) syncGlobalZoom(newStart, newEnd);
        return;
      }

      // Trackpad pinch-to-zoom (ctrlKey) uses smooth exponential factor; mouse wheel uses 1.2x step
      const factor = e.ctrlKey
        ? Math.exp(Math.max(-0.5, Math.min(0.5, e.deltaY * 0.01)))
        : (e.deltaY > 0 ? 1.2 : 1 / 1.2);
      const anchorFrac = Math.max(0, Math.min(1, (e.clientX - rect.left - pL) / plotW));
      const newSpan = Math.max(16, Math.min(n, curSpan * factor));
      const anchorIdx = z.tStart + anchorFrac * curSpan;
      let newStart = anchorIdx - anchorFrac * newSpan;
      let newEnd = newStart + newSpan;
      if (newStart < 0) { newStart = 0; newEnd = Math.min(n, newSpan); }
      else if (newEnd > n) { newEnd = n; newStart = Math.max(0, n - newSpan); }
      if (app.waveform) syncGlobalZoom(newStart, newEnd);
    }, { passive: false, signal });

    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });

    // ------------------------------------------------------------
    // MOBILE / TOUCH GESTURES: 1-finger pan or T1/T2 cursor drag,
    // 2-finger pinch-to-zoom + pan, double-tap zoom/reset
    // ------------------------------------------------------------
    let touchMode = null; // 'pan' | 'pinch' | 't1' | 't2'
    let touchStartX = 0;
    let touchStartZoom = null;
    let pinchStartDist = 0;
    let pinchStartMidX = 0;
    let pinchStartZoom = null;
    let lastTapTime = 0;
    let lastTapX = 0;
    let lastTapY = 0;
    let touchMoved = false;

    this.canvas.addEventListener('touchstart', (e) => {
      const n = this._getSampleCount();
      if (n <= 0) return;
      if (e.touches.length === 1) {
        const t = e.touches[0];
        touchStartX = t.clientX;
        touchMoved = false;
        touchStartZoom = { ...getCurrentGlobalZoom(this.zoom) };
        touchMode = 'pan';

        // Check generous touch hit-target on T1 / T2 cursor handles
        if (app.cursors && app.cursors.enabled) {
          const rect = this.canvas.getBoundingClientRect();
          const localX = t.clientX - rect.left;
          const localY = t.clientY - rect.top;
          if (localY >= 0 && localY <= 34) {
            const pL = getPadL();
            const cw = this.width - pL - padR;
            const span = this.zoom.tEnd - this.zoom.tStart;
            if (cw > 0 && span > 0) {
              const t1X = pL + (app.cursors.t1Idx - this.zoom.tStart) / span * cw;
              const t2X = pL + (app.cursors.t2Idx - this.zoom.tStart) / span * cw;
              if (Math.abs(localX - t1X) <= 24) touchMode = 't1';
              else if (Math.abs(localX - t2X) <= 24) touchMode = 't2';
            }
          }
        }
        e.preventDefault();
      } else if (e.touches.length === 2) {
        const t0 = e.touches[0], t1 = e.touches[1];
        touchMode = 'pinch';
        touchMoved = true;
        pinchStartDist = Math.max(10, Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY));
        pinchStartMidX = (t0.clientX + t1.clientX) * 0.5;
        pinchStartZoom = { ...getCurrentGlobalZoom(this.zoom) };
        e.preventDefault();
      }
    }, { passive: false, signal });

    this.canvas.addEventListener('touchmove', (e) => {
      const n = this._getSampleCount();
      if (n <= 0 || !touchMode) return;
      const pL = getPadL();
      const plotW = Math.max(1, this.width - pL - padR);

      if (touchMode === 'pinch' && e.touches.length >= 2 && pinchStartZoom) {
        e.preventDefault();
        const t0 = e.touches[0], t1 = e.touches[1];
        const dist = Math.max(10, Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY));
        const midX = (t0.clientX + t1.clientX) * 0.5;
        const rect = this.canvas.getBoundingClientRect();
        const anchorFrac = Math.max(0, Math.min(1, (pinchStartMidX - rect.left - pL) / plotW));
        const scale = pinchStartDist / dist;
        const origSpan = pinchStartZoom.tEnd - pinchStartZoom.tStart;
        const newSpan = Math.max(16, Math.min(n, origSpan * scale));
        const anchorIdx = pinchStartZoom.tStart + anchorFrac * origSpan;
        const panDeltaIdx = -((midX - pinchStartMidX) / plotW) * newSpan;
        let newStart = anchorIdx - anchorFrac * newSpan + panDeltaIdx;
        let newEnd = newStart + newSpan;
        if (newStart < 0) { newStart = 0; newEnd = Math.min(n, newSpan); }
        else if (newEnd > n) { newEnd = n; newStart = Math.max(0, n - newSpan); }
        if (app.waveform) syncGlobalZoom(newStart, newEnd);
      } else if (e.touches.length === 1 && touchStartZoom) {
        const t = e.touches[0];
        if (Math.abs(t.clientX - touchStartX) > 4) touchMoved = true;
        e.preventDefault();
        if (touchMode === 'pan') {
          const dx = t.clientX - touchStartX;
          const span = touchStartZoom.tEnd - touchStartZoom.tStart;
          const maxStart = Math.max(0, n - span);
          const newStart = Math.max(0, Math.min(maxStart, touchStartZoom.tStart - (dx / plotW) * span));
          const newEnd = Math.min(n, newStart + span);
          if (app.waveform) syncGlobalZoom(newStart, newEnd);
        } else if (touchMode === 't1' || touchMode === 't2') {
          const rect = this.canvas.getBoundingClientRect();
          const localX = t.clientX - rect.left;
          const frac = Math.max(0, Math.min(1, (localX - pL) / plotW));
          const i0 = Math.max(0, Math.floor(this.zoom.tStart));
          const i1 = Math.min(n, Math.ceil(this.zoom.tEnd));
          const newIdx = Math.round(i0 + frac * (i1 - i0));
          if (touchMode === 't1') app.cursors.t1Idx = newIdx;
          else app.cursors.t2Idx = newIdx;
          drawAllCharts();
          updateCursorReadout();
        }
      }
    }, { passive: false, signal });

    this.canvas.addEventListener('touchend', (e) => {
      if (e.touches.length === 0) {
        // Single-tap in Marker mode places a bookmark directly
        if (!touchMoved && app.interactMode === 'marker' && e.changedTouches && e.changedTouches.length === 1) {
          const n = this._getSampleCount();
          if (n > 0) {
            const t = e.changedTouches[0];
            const rect = this.canvas.getBoundingClientRect();
            const idx = xToSampleIdx(t.clientX - rect.left, n);
            if (typeof placeMarkerAtIndex === 'function') placeMarkerAtIndex(idx);
          }
          touchMode = null;
          return;
        }
        // Double-tap detection (toggle between 2.5x zoom and full view)
        if (!touchMoved && e.changedTouches && e.changedTouches.length === 1) {
          const t = e.changedTouches[0];
          const now = Date.now();
          if (now - lastTapTime < 300 && Math.hypot(t.clientX - lastTapX, t.clientY - lastTapY) < 28) {
            const n = this._getSampleCount();
            const z = getCurrentGlobalZoom(this.zoom);
            if (z.tEnd - z.tStart < n * 0.96) {
              setFullZoom();
            } else if (n > 32) {
              const pL = getPadL();
              const rect = this.canvas.getBoundingClientRect();
              const plotW = Math.max(1, this.width - pL - padR);
              const frac = Math.max(0, Math.min(1, (t.clientX - rect.left - pL) / plotW));
              const center = z.tStart + frac * (z.tEnd - z.tStart);
              const half = Math.max(16, (z.tEnd - z.tStart) * 0.2);
              let s = Math.max(0, center - half);
              let en = Math.min(n, s + half * 2);
              if (en === n) s = Math.max(0, n - half * 2);
              syncGlobalZoom(s, en);
            }
            lastTapTime = 0;
          } else {
            lastTapTime = now;
            lastTapX = t.clientX;
            lastTapY = t.clientY;
          }
        }
        touchMode = null;
        touchStartZoom = null;
        pinchStartZoom = null;
      } else if (e.touches.length === 1 && touchMode === 'pinch') {
        // Smooth transition from 2-finger pinch back to 1-finger pan
        touchMode = 'pan';
        touchStartX = e.touches[0].clientX;
        touchStartZoom = { ...getCurrentGlobalZoom(this.zoom) };
        pinchStartZoom = null;
      }
    }, { signal });

    this.canvas.addEventListener('touchcancel', () => {
      touchMode = null;
      touchStartZoom = null;
      pinchStartZoom = null;
    }, { signal });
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
    const w = this.width, h = this.height;
    ctx.clearRect(0, 0, w, h);

    const theme = getChartTheme();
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
    const isNormalized = this.isOverlay && app.overlayNormalized;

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

    if (isNormalized) {
      yMin = 0;
      yMax = 100;
    } else {
      this._lastYRange = { yMin, yMax };
      if (app.yLocked && this.lockedYRange) {
        yMin = this.lockedYRange.yMin;
        yMax = this.lockedYRange.yMax;
      }
      const yPad = (yMax - yMin) * 0.08;
      yMin -= yPad;
      yMax += yPad;
    }

    const isFirstVisible = this.isOverlay || (() => {
      if (!app.waveform) return true;
      const chs = app.waveform.channels;
      for (let k = 0; k < chs.length; k++) {
        if (chs[k].enabled) return chs[k].chNumber === this.channel.chNumber;
      }
      return true;
    })();

    const isLastVisible = this.isOverlay || (() => {
      if (!app.waveform) return true;
      const chs = app.waveform.channels;
      for (let k = chs.length - 1; k >= 0; k--) {
        if (chs[k].enabled) return chs[k].chNumber === this.channel.chNumber;
      }
      return true;
    })();

    const padL = w < 460 ? 40 : 52, padR = w < 460 ? 8 : 12, padT = 8;
    const padB = isLastVisible ? 18 : 6;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    if (plotW <= 4 || plotH <= 4) return;

    // Grid
    ctx.strokeStyle = theme.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i <= 4; i++) {
      const y = padT + (plotH * i / 4);
      ctx.moveTo(padL, y); ctx.lineTo(padL + plotW, y);
    }
    for (let i = 0; i <= 10; i++) {
      const x = padL + (plotW * i / 10);
      ctx.moveTo(x, padT); ctx.lineTo(x, padT + plotH);
    }
    ctx.stroke();

    // Y labels
    ctx.fillStyle = theme.axisText;
    ctx.font = '10px JetBrains Mono, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillText(isNormalized ? '100%' : formatAxisNumber(yMax), padL - 5, padT + 2);
    ctx.textBaseline = 'middle';
    ctx.fillText(isNormalized ? '50%' : formatAxisNumber((yMin + yMax) / 2), padL - 5, padT + plotH / 2);
    ctx.textBaseline = 'bottom';
    ctx.fillText(isNormalized ? '0%' : formatAxisNumber(yMin), padL - 5, padT + plotH - 2);

    // X time labels on bottom chart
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

    // Zero line (non-normalized only)
    if (!isNormalized && yMin < 0 && yMax > 0) {
      ctx.strokeStyle = theme.zeroLine;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      const y0 = padT + (yMax - 0) * yScale;
      ctx.moveTo(padL, y0); ctx.lineTo(padL + plotW, y0);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Plot traces
    for (const { ch, ds } of series) {
      const { xs, ys } = ds;
      const chMin = ds.yMin;
      const chSpan = (ds.yMax - ds.yMin) || 1;
      ctx.save();
      ctx.strokeStyle = ch.isRef ? '#8b5cf6' : getChColor(ch.chNumber);
      ctx.lineWidth = ch.isRef ? 1.4 : (this.isOverlay ? 1.4 : 1.3);
      if (ch.isRef) {
        ctx.globalAlpha = 0.72;
        ctx.setLineDash([6, 4]);
      }
      ctx.beginPath();

      const isDigital = ch.kind === 'digital';
      let started = false;
      let prevPy = 0;
      for (let i = 0; i < xs.length; i++) {
        const rawY = ys[i];
        if (!Number.isFinite(rawY)) { started = false; continue; }
        const yVal = isNormalized ? (8 + ((rawY - chMin) / chSpan) * 84) : rawY;
        const px = padL + xs[i] * xScale;
        const py = padT + (yMax - yVal) * yScale;
        if (!started) { ctx.moveTo(px, py); started = true; }
        else if (isDigital) { ctx.lineTo(px, prevPy); ctx.lineTo(px, py); }
        else { ctx.lineTo(px, py); }
        prevPy = py;
      }
      ctx.stroke();
      ctx.restore();
    }

    // Search event markers (if active on one of this chart's channels)
    if (app.search && app.search.matches.length > 0) {
      const sCh = app.waveform && app.waveform.channels[app.search.channelIdx];
      if (sCh && activeChannels.some(c => c.chNumber === sCh.chNumber)) {
        const matches = app.search.matches;
        const curMatchIdx = app.search.currentIdx;
        ctx.save();
        for (let m = 0; m < matches.length; m++) {
          const idx = matches[m];
          if (idx < i0 || idx > i1) continue;
          const px = padL + (idx - i0) * xScale;
          const isCur = m === curMatchIdx;
          ctx.strokeStyle = isCur ? '#ef4444' : 'rgba(245, 158, 11, 0.55)';
          ctx.lineWidth = isCur ? 1.5 : 1;
          ctx.beginPath();
          ctx.moveTo(px, padT);
          ctx.lineTo(px, padT + plotH);
          ctx.stroke();
          if (isCur) {
            ctx.fillStyle = '#ef4444';
            ctx.beginPath();
            ctx.arc(px, padT + 6, 3.5, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        ctx.restore();
      }
    }

    // Protocol decoder bubbles (supports multiple active decoders + selected highlight)
    const activeDecoders = (app.decoders && app.decoders.length > 0)
      ? app.decoders
      : (app.decode && app.decode.frames && app.decode.frames.length > 0 ? [app.decode] : []);
    if (activeDecoders.length > 0 && app.waveform) {
      let laneOffset = 0;
      for (const dec of activeDecoders) {
        if (!dec.frames || dec.frames.length === 0) continue;
        const dCh = app.waveform.channels[dec.channelIdx];
        if (!dCh || !activeChannels.some(c => c.chNumber === dCh.chNumber)) continue;
        const bh = 16;
        const by = padT + plotH - bh - 3 - laneOffset * (bh + 3);
        if (by < padT) break;
        laneOffset++;
        ctx.save();
        ctx.font = '600 10px JetBrains Mono, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (let fi = 0; fi < dec.frames.length; fi++) {
          const f = dec.frames[fi];
          if (f.endIdx < i0 || f.startIdx > i1) continue;
          const x1 = Math.max(padL, padL + (f.startIdx - i0) * xScale);
          const x2 = Math.min(padL + plotW, padL + (f.endIdx - i0) * xScale);
          const bw = Math.max(6, x2 - x1);
          const isSel = app.decodeSelected && app.decodeSelected.decoderId === dec.id && app.decodeSelected.frameIdx === fi;
          ctx.fillStyle = isSel ? 'rgba(245, 158, 11, 0.34)' : (f.ok ? theme.bubbleBg : theme.bubbleErrBg);
          ctx.strokeStyle = isSel ? '#f59e0b' : (f.ok ? theme.bubbleStroke : theme.bubbleErrStroke);
          ctx.lineWidth = isSel ? 2 : 1;
          ctx.beginPath();
          ctx.rect(x1, by, bw, bh);
          ctx.fill();
          ctx.stroke();
          if (bw >= 24) {
            const lbl = (typeof formatDecodedFrameText === 'function')
              ? formatDecodedFrameText(f, dec.radix || 'hex')
              : f.label;
            ctx.fillStyle = theme.bubbleText;
            const tw = ctx.measureText(lbl).width;
            if (tw + 6 <= bw) {
              ctx.fillText(lbl, x1 + bw / 2, by + bh / 2);
            } else if (f.value !== undefined) {
              const shortHex = f.value.toString(16).toUpperCase().padStart(2, '0');
              if (ctx.measureText(shortHex).width + 4 <= bw) {
                ctx.fillText(shortHex, x1 + bw / 2, by + bh / 2);
              }
            }
          }
        }
        ctx.restore();
      }
    }

    // Timeline bookmarks / markers
    if (app.markers && app.markers.length > 0) {
      ctx.save();
      ctx.font = '600 9px JetBrains Mono, monospace';
      for (const mk of app.markers) {
        if (mk.idx < i0 || mk.idx > i1) continue;
        const px = padL + (mk.idx - i0) * xScale;
        const isHovered = app.hoverPreview && app.hoverPreview.hoverTarget === ('marker:' + mk.id);
        ctx.strokeStyle = isHovered ? '#7c3aed' : '#8b5cf6';
        ctx.lineWidth = isHovered ? 2 : 1;
        ctx.setLineDash(isHovered ? [] : [2, 2]);
        ctx.beginPath();
        ctx.moveTo(px, padT); ctx.lineTo(px, padT + plotH);
        ctx.stroke();
        ctx.setLineDash([]);
        const tw = ctx.measureText(mk.label).width;
        const pw = tw + 8;
        const pxBox = Math.min(padL + plotW - pw, Math.max(padL, px));
        ctx.fillStyle = isHovered ? '#7c3aed' : '#8b5cf6';
        ctx.fillRect(pxBox, padT + 14, pw, 13);
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(mk.label, pxBox + 4, padT + 20.5);
      }
      ctx.restore();
    }

    // Channel badge in top-left
    if (!this.isOverlay && this.channel) {
      const ch = this.channel;
      const scaleTag = (ch.scale !== 1 || ch.offset !== 0)
        ? ` ×${ch.scale}${ch.offset ? (ch.offset > 0 ? `+${ch.offset}` : ch.offset) : ''}`
        : '';
      const unitTag = ch.unit ? ` [${ch.unit}]` : '';
      const badgeText = `${ch.name}${unitTag}${scaleTag}`;
      ctx.font = '600 10px JetBrains Mono, monospace';
      const tw = ctx.measureText(badgeText).width;
      ctx.fillStyle = theme.badgeBg;
      ctx.fillRect(padL + 4, padT + 2, tw + 16, 16);
      ctx.fillStyle = getChColor(ch.chNumber);
      ctx.fillRect(padL + 6, padT + 5, 4, 10);
      ctx.fillStyle = theme.badgeText;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(badgeText, padL + 14, padT + 10);
    }

    // Cursor overlay
    if (app.cursors && app.cursors.enabled) {
      drawCursorOverlay(ctx, activeChannels, i0, i1, padL, padT, plotW, plotH, yMin, yMax, isNormalized ? series : null);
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
          ctx.fillStyle = isZoom ? 'rgba(34, 197, 94, 0.14)' : 'rgba(59, 130, 246, 0.14)';
          ctx.fillRect(cx1, padT, cx2 - cx1, plotH);
          ctx.strokeStyle = isZoom ? '#22c55e' : '#3b82f6';
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 2]);
          ctx.beginPath();
          ctx.moveTo(cx1, padT); ctx.lineTo(cx1, padT + plotH);
          ctx.moveTo(cx2, padT); ctx.lineTo(cx2, padT + plotH);
          ctx.stroke();
          ctx.setLineDash([]);

          if (isFirstVisible && cx2 - cx1 > 10) {
            const dSamples = Math.abs(app.boxSelect.endIdx - app.boxSelect.startIdx);
            const dtSec = dSamples * activeChannels[0].sampleInterval;
            const pillText = isZoom
              ? `放大 ${formatTime(dtSec)}`
              : (dtSec > 0 ? `Δt ${formatTime(dtSec)} · ${formatFreq(1 / dtSec)}` : `Δt 0`);
            ctx.save();
            ctx.font = '600 10px JetBrains Mono, monospace';
            const pw = ctx.measureText(pillText).width + 12;
            const ph = 17;
            const pxBox = Math.max(padL, Math.min(padL + plotW - pw, (cx1 + cx2 - pw) * 0.5));
            const pyBox = padT + 4;
            ctx.fillStyle = isZoom ? 'rgba(22, 163, 74, 0.90)' : 'rgba(37, 99, 235, 0.90)';
            ctx.beginPath();
            if (ctx.roundRect) ctx.roundRect(pxBox, pyBox, pw, ph, 4);
            else ctx.rect(pxBox, pyBox, pw, ph);
            ctx.fill();
            ctx.fillStyle = '#ffffff';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(pillText, pxBox + pw / 2, pyBox + ph / 2 + 0.5);
            ctx.restore();
          }
        }
      }
    }

    // Live hover preview line, per-channel value dot/badge & top label (Bookmark / Cursor / Alt)
    if (app.hoverPreview && app.hoverPreview.active && !(app.boxSelect && app.boxSelect.active)) {
      const hIdx = app.hoverPreview.idx;
      const previewKind = app.hoverPreview.previewKind || app.interactMode;
      if (hIdx >= i0 && hIdx <= i1 && (previewKind === 'marker' || previewKind === 'cursor')) {
        const px = padL + (hIdx - i0) * xScale;
        const dt = activeChannels[0].sampleInterval;
        const isAbs = app.timeAxisMode === 'absolute';
        const tSec = isAbs
          ? ((app.waveform ? app.waveform.tOrigin : 0) + hIdx * dt)
          : ((hIdx - i0) * dt);
        const timeStr = formatTime(tSec) + (app.hoverPreview.snapped ? ' · 吸附' : '');

        ctx.save();
        if (previewKind === 'marker') {
          ctx.strokeStyle = 'rgba(139, 92, 246, 0.60)';
          ctx.lineWidth = 1.5;
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.moveTo(px, padT); ctx.lineTo(px, padT + plotH);
          ctx.stroke();
          ctx.setLineDash([]);

          if (isFirstVisible) {
            const nextLbl = (typeof getNextMarkerLabel === 'function')
              ? getNextMarkerLabel()
              : ('M' + ((app.markers ? app.markers.length : 0) + 1));
            const tagText = `${nextLbl} · ${timeStr}`;
            ctx.font = '600 10px JetBrains Mono, monospace';
            const pillW = ctx.measureText(tagText).width + 12;
            const pillH = 17;
            const pillX = Math.max(padL, Math.min(padL + plotW - pillW, px - pillW / 2));
            const pillY = padT + 2;
            ctx.fillStyle = 'rgba(139, 92, 246, 0.90)';
            ctx.beginPath();
            if (ctx.roundRect) ctx.roundRect(pillX, pillY, pillW, pillH, 4);
            else ctx.rect(pillX, pillY, pillW, pillH);
            ctx.fill();
            ctx.fillStyle = '#ffffff';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(tagText, pillX + pillW / 2, pillY + pillH / 2 + 0.5);
          }
        } else {
          ctx.strokeStyle = isDarkTheme() ? 'rgba(96, 165, 250, 0.68)' : 'rgba(59, 130, 246, 0.62)';
          ctx.lineWidth = 1.25;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(px, padT); ctx.lineTo(px, padT + plotH);
          ctx.stroke();
          ctx.setLineDash([]);

          if (isFirstVisible) {
            const tagText = timeStr;
            ctx.font = '600 10px JetBrains Mono, monospace';
            const pillW = ctx.measureText(tagText).width + 12;
            const pillH = 17;
            const pillX = Math.max(padL, Math.min(padL + plotW - pillW, px - pillW / 2));
            const pillY = padT + 2;
            ctx.fillStyle = isDarkTheme() ? 'rgba(30, 58, 138, 0.92)' : 'rgba(37, 99, 235, 0.90)';
            ctx.beginPath();
            if (ctx.roundRect) ctx.roundRect(pillX, pillY, pillW, pillH, 4);
            else ctx.rect(pillX, pillY, pillW, pillH);
            ctx.fill();
            ctx.fillStyle = '#ffffff';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(tagText, pillX + pillW / 2, pillY + pillH / 2 + 0.5);
          }
        }

        // Per-channel live value dot & compact readout pill
        const yScaleHover = plotH / Math.max(1e-12, yMax - yMin);
        const maxChReadouts = this.isOverlay ? Math.min(activeChannels.length, 4) : 1;
        for (let k = 0; k < maxChReadouts; k++) {
          const ch = activeChannels[k];
          if (!ch || !ch.samples || hIdx < 0 || hIdx >= ch.samples.length) continue;
          const rawVal = ch.samples[hIdx];
          if (!Number.isFinite(rawVal)) continue;
          const scaledVal = rawVal * (ch.scale || 1) + (ch.offset || 0);
          const plotVal = isNormalized
            ? (ch.max > ch.min ? ((rawVal - ch.min) / (ch.max - ch.min)) : 0.5)
            : scaledVal;
          const py = Math.max(padT + 3, Math.min(padT + plotH - 3, padT + plotH - (plotVal - yMin) * yScaleHover));
          const col = getChColor(ch.chNumber);

          ctx.fillStyle = col;
          ctx.beginPath();
          ctx.arc(px, py, 3.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = isDarkTheme() ? '#0d1117' : '#ffffff';
          ctx.lineWidth = 1.2;
          ctx.stroke();

          if (!this.isOverlay) {
            const valText = ch.kind === 'digital'
              ? (rawVal > (ch.min + ch.max) * 0.5 ? 'HIGH (1)' : 'LOW (0)')
              : `${formatAxisNumber(scaledVal)}${ch.unit ? ' ' + ch.unit : ''}`;
            ctx.font = '600 9.5px JetBrains Mono, monospace';
            const vw = ctx.measureText(valText).width + 10;
            const vh = 15;
            const placeLeft = (px + 8 + vw > padL + plotW);
            const vx = placeLeft ? Math.max(padL + 2, px - 8 - vw) : (px + 8);
            const vy = Math.max(padT + 20, Math.min(padT + plotH - vh - 3, py - vh / 2));
            ctx.fillStyle = theme.badgeBg;
            ctx.strokeStyle = col;
            ctx.lineWidth = 1;
            ctx.beginPath();
            if (ctx.roundRect) ctx.roundRect(vx, vy, vw, vh, 3);
            else ctx.rect(vx, vy, vw, vh);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = theme.badgeText;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(valText, vx + vw / 2, vy + vh / 2 + 0.5);
          }
        }
        ctx.restore();
      }
    }

    // Update visible-window auto measurements
    if (!this._lastStatsRange || this._lastStatsRange.i0 !== i0 || this._lastStatsRange.i1 !== i1) {
      this._lastStatsRange = { i0, i1 };
      for (const ch of activeChannels) updateStatsPanel(ch, i0, i1);
    }
    if (app.cursors && app.cursors.enabled) updateCursorReadout();
  }
}

function drawCursorOverlay(ctx, channels, i0, i1, padL, padT, plotW, plotH, yMin, yMax, normSeries) {
  const span = i1 - i0;
  if (span <= 0) return;
  const xScale = plotW / span;
  const yScale = plotH / (yMax - yMin);
  const chList = Array.isArray(channels) ? channels : [channels];

  function renderCursor(idx, label, color) {
    const offset = idx - i0;
    if (offset < 0 || offset > span) return;
    const x = padL + offset * xScale;

    const isHovered = app.hoverPreview && app.hoverPreview.hoverTarget === (label === 'T1' ? 't1' : 't2');
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = isHovered ? 2 : 1;
    ctx.setLineDash(isHovered ? [] : [4, 3]);
    ctx.beginPath();
    ctx.moveTo(x, padT); ctx.lineTo(x, padT + plotH);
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

    const samplePos = i0 + Math.round(offset);
    for (let k = 0; k < chList.length; k++) {
      const ch = chList[k];
      if (samplePos < 0 || samplePos >= ch.samples.length) continue;
      const v = getChannelDisplayValue(ch, samplePos);
      if (!Number.isFinite(v)) continue;
      let yPlotVal = v;
      if (normSeries && normSeries[k]) {
        const ds = normSeries[k].ds;
        yPlotVal = 8 + ((v - ds.yMin) / ((ds.yMax - ds.yMin) || 1)) * 84;
      }
      const y = padT + (yMax - yPlotVal) * yScale;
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

    const theme = getChartTheme();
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

    ctx.strokeStyle = theme.grid;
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

    ctx.fillStyle = theme.axisText;
    ctx.font = '10px JetBrains Mono, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillText(isDb ? `${yMax.toFixed(0)} dB` : formatAxisNumber(yMax), padL - 5, padT);
    ctx.textBaseline = 'middle';
    ctx.fillText(isDb ? `${((yMin + yMax) / 2).toFixed(0)} dB` : formatAxisNumber(yMax / 2), padL - 5, padT + plotH / 2);
    ctx.textBaseline = 'bottom';
    ctx.fillText(isDb ? `${yMin.toFixed(0)} dB` : '0', padL - 5, padT + plotH);

    ctx.textBaseline = 'top';
    for (let i = 0; i <= 5; i++) {
      const f = (fft.nyquist * i) / 5;
      const x = padL + (plotW * i / 5);
      ctx.textAlign = i === 0 ? 'left' : (i === 5 ? 'right' : 'center');
      ctx.fillText(i === 0 ? '0 Hz' : formatFreq(f), x, padT + plotH + 4);
    }

    const bins = vals.length;
    ctx.strokeStyle = getChColor(ch.chNumber);
    ctx.lineWidth = 1.3;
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
  const m = computeWindowMeasurements(ch, i0, i1);
  // 1. Amplitude stats row
  const row = document.querySelector(`#statsTbody tr[data-ch="${ch.chNumber}"]`);
  if (row) {
    const cells = ['s-min', 's-max', 's-p2p', 's-mean', 's-rms', 's-std'];
    if (m) {
      row.querySelector('.s-min').textContent = formatAxisNumber(m.min);
      row.querySelector('.s-max').textContent = formatAxisNumber(m.max);
      row.querySelector('.s-p2p').textContent = formatAxisNumber(m.p2p);
      row.querySelector('.s-mean').textContent = formatAxisNumber(m.mean);
      row.querySelector('.s-rms').textContent = formatAxisNumber(m.rms);
      row.querySelector('.s-std').textContent = formatAxisNumber(m.std);
      cells.forEach(c => row.querySelector('.' + c).classList.remove('s-empty'));
    } else {
      cells.forEach(c => {
        const el = row.querySelector('.' + c);
        el.textContent = '-';
        el.classList.add('s-empty');
      });
    }
  }
  // 2. Timing / AC auto-measurements row
  const tRow = document.querySelector(`#timingTbody tr[data-ch="${ch.chNumber}"]`);
  if (tRow) {
    tRow.querySelector('.t-freq').textContent = (m && Number.isFinite(m.freq)) ? formatFreq(m.freq) : '-';
    tRow.querySelector('.t-duty').textContent = (m && Number.isFinite(m.duty)) ? m.duty.toFixed(1) + '%' : '-';
    tRow.querySelector('.t-rise').textContent = (m && Number.isFinite(m.riseTime)) ? formatTime(m.riseTime) : '-';
    tRow.querySelector('.t-fall').textContent = (m && Number.isFinite(m.fallTime)) ? formatTime(m.fallTime) : '-';
  }
}

function formatTime(t) {
  if (!Number.isFinite(t)) return '-';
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
