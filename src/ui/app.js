// ============================================================
// UI / APP CONTROLLER (v2.1 UNIVERSAL WAVEFORM VIEWER)
// ============================================================

let app = {
  waveform: null,
  rawBuffer: null,
  fileName: '',
  charts: [],
  fftChart: null,
  yLocked: false,
  overlayMode: false,
  overlayNormalized: false,
  timeAxisMode: 'relative', // 'relative' | 'absolute'
  fftVisible: false,
  fftChannelIdx: 0,
  xyVisible: false,
  xyChX: 0,
  xyChY: 1,
  loadSeq: 0,
  searchVisible: false,
  search: { channelIdx: 0, mode: 'rising', threshold: 0, matches: [], currentIdx: -1 },
  decodeVisible: false,
  decode: { protocol: 'uart', channelIdx: 0, frames: [] },
  decoders: [],             // [{ id, seq, protocol, ch1Idx, ch2Idx, channelIdx, baudRate, threshold, radix, frames }]
  decoderSeq: 1,
  editingDecoderId: null,
  decodeSelected: null,     // { decoderId, frameIdx }
  decodeFlatRows: [],       // flattened & sorted rows for results table
  decodeSearchMatches: [],  // indices into decodeFlatRows
  decodeSearchCur: -1,
  rightTab: 'measure',      // 'measure' | 'decode'
  interactMode: 'pan',      // 'pan' | 'cursor' | 'marker'
  hoverPreview: { active: false, idx: 0, hoverTarget: null },
  markers: [],              // [{ id, idx, label }]
  cropFormat: 'csv',        // 'bin' | 'csv' | 'json' | 'png'
  outlierMaxAbsVolt: 100,
  globalZoom: { tStart: null, tEnd: null },
  cursors: { enabled: false, t1Idx: 0, t2Idx: 0 },
  pendingRaw: null,
  pendingDropFile: null,
  editingChannelIdx: -1,
};

const $ = (id) => document.getElementById(id);

function setStatus(text, kind = '') {
  const dot = $('statusDot');
  dot.className = 'status-dot' + (kind ? ' ' + kind : '');
  $('statusText').textContent = text;
}

let toastTimer = null;
function showToast(text, kind = '') {
  const t = $('toast');
  t.textContent = text;
  t.className = 'toast show' + (kind ? ' ' + kind : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}

function showLoading(title, sub) {
  $('loadingTitle').textContent = title;
  $('loadingSub').textContent = sub || '';
  $('progressFill').style.width = '12%';
  $('loadingOverlay').style.display = 'grid';
}

function setProgress(p) {
  $('progressFill').style.width = Math.min(100, Math.max(0, p * 100)) + '%';
}

function hideLoading() {
  $('loadingOverlay').style.display = 'none';
}

function formatBytes(n) {
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / (1024 * 1024)).toFixed(2) + ' MB';
}

function formatFreq(hz) {
  if (!Number.isFinite(hz) || hz <= 0) return '-';
  if (hz >= 1e9) return (hz / 1e9).toFixed(3) + ' GHz';
  if (hz >= 1e6) return (hz / 1e6).toFixed(3) + ' MHz';
  if (hz >= 1e3) return (hz / 1e3).toFixed(3) + ' kHz';
  if (hz >= 1)   return hz.toFixed(2) + ' Hz';
  return (hz * 1e3).toFixed(2) + ' mHz';
}

function formatSampleRate(sr) {
  if (!Number.isFinite(sr) || sr <= 0) return '-';
  if (sr >= 1e9) return (sr / 1e9).toFixed(3) + ' GSa/s';
  if (sr >= 1e6) return (sr / 1e6).toFixed(3) + ' MSa/s';
  if (sr >= 1e3) return (sr / 1e3).toFixed(3) + ' kSa/s';
  return sr.toFixed(2) + ' Sa/s';
}

// ============================================================
// THEME (LIGHT / DARK OSCILLOSCOPE) + PERSISTENCE
// ============================================================

function applyTheme(theme) {
  const isDark = theme === 'dark';
  document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
  const btn = $('btnTheme');
  if (btn) btn.textContent = isDark ? '🌙' : '☀';
  try { localStorage.setItem('wv_theme', isDark ? 'dark' : 'light'); } catch (_) {}
  if (app.waveform) {
    rebuildChartsAndLegend();
    populateSidebar(app.waveform);
    drawAllCharts();
  }
}

function toggleTheme() {
  applyTheme(isDarkTheme() ? 'light' : 'dark');
}

(function initSavedTheme() {
  try {
    const saved = localStorage.getItem('wv_theme');
    if (saved === 'dark') applyTheme('dark');
  } catch (_) {}
})();

// ============================================================
// FILE LOADING, DEMO WAVEFORM & MULTI-FILE APPEND
// ============================================================

async function loadFile(file, options = {}) {
  if (!file) return;
  if (/\.wvproj$/i.test(file.name)) {
    await importSessionFromFile(file);
    return;
  }
  const append = Boolean(options.append && app.waveform);
  const mySeq = ++app.loadSeq;

  showLoading(append ? '正在追加对比文件…' : '正在读取文件…', file.name);
  setStatus('读取中', 'warn');

  try {
    const arrayBuffer = await file.arrayBuffer();
    if (mySeq !== app.loadSeq) return;
    setProgress(0.35);
    await new Promise(r => setTimeout(r, 16));
    if (mySeq !== app.loadSeq) return;

    const useWorker = arrayBuffer.byteLength >= 1024 * 1024;
    showLoading('正在解析波形数据…', useWorker ? '后台 Worker 加速解析中' : '自动识别文件格式');
    setStatus('解析中', 'warn');

    let parsed;
    try {
      parsed = await parseWaveformAsync(arrayBuffer, file.name, {
        maxAbsVolt: app.outlierMaxAbsVolt,
        forceParser: options.forceParser,
        rawConfig: options.rawConfig,
      });
    } catch (parseErr) {
      if (mySeq !== app.loadSeq) return;
      if (parseErr && parseErr.code === 'UNKNOWN_FORMAT') {
        hideLoading();
        setStatus('等待参数', 'warn');
        openRawModal(arrayBuffer, file.name, append);
        return;
      }
      throw parseErr;
    }

    if (mySeq !== app.loadSeq) return;
    setProgress(0.78);
    // Release unused large rawBuffer (>32 MB) for non-RIGOL formats to cut RAM usage in half
    const keepBuffer = (parsed.supportsBinaryCrop || arrayBuffer.byteLength <= 32 * 1024 * 1024) ? arrayBuffer : null;
    applyParsedWaveform(parsed, keepBuffer, file.name, append);
  } catch (err) {
    if (mySeq !== app.loadSeq) return;
    console.error(err);
    hideLoading();
    setStatus('错误', 'err');
    showToast(err.message || '文件加载失败', 'err');
  }
}

function loadDemoWaveform() {
  const wf = generateDemoWaveform();
  applyParsedWaveform(wf, null, 'demo_buck_uart.sim', false);
}

function applyParsedWaveform(parsed, arrayBuffer, fileName, append) {
  if (append && app.waveform) {
    const added = mergeAppendWaveform(app.waveform, parsed, fileName);
    rebuildChartsAndLegend();
    populateSidebar(app.waveform);
    drawAllCharts();
    setProgress(1.0);
    setStatus('已追加', 'ok');
    showToast(`已追加 ${added.length} 个通道（来自 ${fileName}）`, 'ok');
    updateFooterInfo();
    setTimeout(hideLoading, 160);
    return;
  }

  app.waveform = parsed;
  app.rawBuffer = arrayBuffer;
  app.fileName = fileName;
  app.globalZoom = { tStart: 0, tEnd: parsed.nSamples };
  app.yLocked = false;
  app.fftChannelIdx = 0;
  app.search = { channelIdx: 0, mode: 'rising', threshold: 0, matches: [], currentIdx: -1 };
  app.decode = { protocol: 'uart', channelIdx: 0, frames: [] };
  app.decoders = [];
  app.decoderSeq = 1;
  app.editingDecoderId = null;
  app.decodeSelected = null;
  app.decodeFlatRows = [];
  app.decodeSearchMatches = [];
  app.decodeSearchCur = -1;
  app.markers = [];
  app.cropFormat = parsed.supportsBinaryCrop ? 'bin' : (parsed.parserId === 'keysight-bin' ? 'ksbin' : 'csv');

  initCursorsForNewWaveform(false);

  $('dropZone').style.display = 'none';
  $('chartsContainer').style.display = 'flex';
  $('chartsContainer').style.flexDirection = 'column';
  $('chartsContainer').style.gap = '8px';
  $('chartsContainer').style.flex = '1 1 0';
  $('chartsContainer').style.minHeight = '0';
  $('chartLegend').style.display = 'flex';
  $('chartLegend').style.flexShrink = '0';
  $('viewToolbar').style.display = 'inline-flex';
  $('timeReadout').style.display = 'inline-block';
  $('btnAppendFile').disabled = false;
  $('btnCropSave').disabled = false;
  if ($('btnSaveSession')) $('btnSaveSession').disabled = false;
  if ($('btnLoadSession')) $('btnLoadSession').disabled = false;
  $('btnLockY').classList.remove('active');
  $('btnFullZoom').classList.add('active');
  $('fileName').textContent = fileName;
  $('searchCount').textContent = '0 处';
  if ($('decConfigBox')) $('decConfigBox').style.display = 'none';

  // Auto-restore saved workspace session for this file fingerprint if present
  const savedSess = typeof loadAutoSavedSession === 'function' ? loadAutoSavedSession(parsed, fileName) : null;
  if (savedSess) {
    applySessionSnapshotToWaveform(parsed, app, savedSess);
    for (const dec of app.decoders) executeDecoder(dec);
    $('btnLockY').classList.toggle('active', app.yLocked);
    $('btnOverlay').classList.toggle('active', app.overlayMode);
    $('btnNormalize').style.display = app.overlayMode ? 'flex' : 'none';
    $('btnNormalize').classList.toggle('active', Boolean(app.overlayNormalized));
    $('btnTimeMode').classList.toggle('active', app.timeAxisMode === 'absolute');
    if (app.cursors.enabled) {
      $('btnToggleCursors').classList.add('active');
      $('btnToggleCursors').textContent = '关闭光标';
      $('cursorReadout').style.display = 'block';
    }
  }
  syncXyChannelSelects();
  renderDecoderPanel();

  rebuildChartsAndLegend();
  populateSidebar(parsed);
  renderMarkersList();
  updateToolbarMenuBadges();
  drawAllCharts();
  updateTimeReadout(0, parsed.nSamples);
  updateFooterInfo();

  setProgress(1.0);
  setStatus('已加载', 'ok');
  showToast(`已加载 ${parsed.format.name} · ${parsed.channels.length} 个通道`, 'ok');
  setTimeout(hideLoading, 160);
}

function updateFooterInfo() {
  const wf = app.waveform;
  if (!wf) { $('footerInfo').textContent = '尚未加载波形'; return; }
  $('footerInfo').textContent =
    `${wf.format.name} · ${wf.channels.length} 个通道 · ` +
    `${wf.nSamples.toLocaleString()} 点/通道 · ` +
    `${formatSampleRate(wf.sampleRate)} · ${formatTime(wf.duration)}`;
}

// ============================================================
// CHART BUILDING, LEGEND & SIDEBAR
// ============================================================

function populateChannelSelectors(wf) {
  const fill = (selId, selectedIdx, includeNone = false) => {
    const sel = $(selId);
    if (!sel) return;
    sel.innerHTML = '';
    if (includeNone) {
      const noneOpt = document.createElement('option');
      noneOpt.value = '-1';
      noneOpt.textContent = '(无 / 不选)';
      if (selectedIdx === -1) noneOpt.selected = true;
      sel.appendChild(noneOpt);
    }
    wf.channels.forEach((ch, idx) => {
      const opt = document.createElement('option');
      opt.value = String(idx);
      opt.textContent = ch.name;
      if (idx === selectedIdx) opt.selected = true;
      sel.appendChild(opt);
    });
  };
  fill('fftChSelect', Math.min(app.fftChannelIdx, wf.channels.length - 1));
  fill('searchChSelect', Math.min(app.search.channelIdx, wf.channels.length - 1));
  const defaultDecodeCh = wf.channels.findIndex(c => c.kind === 'digital');
  fill('decodeCh1', defaultDecodeCh >= 0 ? defaultDecodeCh : 0);
  fill('decodeCh2', Math.min(1, wf.channels.length - 1), true);
  fill('decodeCh3', -1, true);
  fill('decodeCh4', -1, true);

  // Auto-fill search threshold with selected channel midpoint
  const sCh = wf.channels[parseInt($('searchChSelect').value, 10) || 0];
  if (sCh && $('searchThreshold') && $('searchThreshold').value === '') {
    $('searchThreshold').value = ((sCh.min + sCh.max) * 0.5).toPrecision(4);
  }
}

function rebuildChartsAndLegend() {
  const wf = app.waveform;
  if (!wf) return;

  if (app.charts && app.charts.length) {
    for (const oldChart of app.charts) oldChart.destroy();
  }
  app.charts = [];
  for (const ch of wf.channels) ch._chart = null;

  const containerRoot = $('chartsContainer');
  containerRoot.innerHTML = '';

  const z = getCurrentGlobalZoom({ tStart: 0, tEnd: wf.nSamples });

  if (app.overlayMode) {
    const box = document.createElement('div');
    box.className = 'chart-container';
    const canvas = document.createElement('canvas');
    canvas.className = `mode-${app.interactMode || 'pan'}`;
    canvas.style.width = '100%';
    canvas.style.display = 'block';
    box.appendChild(canvas);
    containerRoot.appendChild(box);

    const chart = new WaveformChart(canvas, wf.channels, true);
    chart.zoom.tStart = z.tStart;
    chart.zoom.tEnd = z.tEnd;
    app.charts.push(chart);
    for (const ch of wf.channels) ch._chart = chart;
    requestAnimationFrame(() => chart.resize());
  } else {
    for (const ch of wf.channels) {
      const box = document.createElement('div');
      box.className = 'chart-container';
      box.style.display = ch.enabled ? 'block' : 'none';
      const canvas = document.createElement('canvas');
      canvas.className = `mode-${app.interactMode || 'pan'}`;
      canvas.style.width = '100%';
      canvas.style.display = 'block';
      box.appendChild(canvas);
      containerRoot.appendChild(box);

      const chart = new WaveformChart(canvas, ch, false);
      chart.zoom.tStart = z.tStart;
      chart.zoom.tEnd = z.tEnd;
      app.charts.push(chart);
      ch._chart = chart;
      requestAnimationFrame(() => chart.resize());
    }
  }

  const legend = $('chartLegend');
  legend.innerHTML = '';
  wf.channels.forEach((ch, idx) => {
    const item = document.createElement('div');
    item.className = 'legend-item' + (ch.enabled ? ' active' : '');
    const scaleTxt = (ch.scale !== 1 || ch.offset !== 0) ? `×${ch.scale}` : '';
    const badge = scaleTxt ? `${scaleTxt} ${ch.unit || ''}`.trim() : (ch.unit || '');

    item.innerHTML = `
      <span class="swatch" style="background:${getChColor(ch.chNumber)}"></span>
      <span class="ch-label">${ch.name}</span>
      ${badge ? `<span class="ch-badge">${badge}</span>` : ''}
      <button type="button" class="ch-cfg-btn" title="设置探头倍率 / 偏移 / 单位">⚙</button>
      ${(ch.isMath || ch.isAppended) ? `<button type="button" class="ch-del-btn" title="移除此通道">&times;</button>` : ''}
    `;

    item.addEventListener('click', (e) => {
      if (e.target.closest('.ch-cfg-btn') || e.target.closest('.ch-del-btn')) return;
      ch.enabled = !ch.enabled;
      item.classList.toggle('active', ch.enabled);
      if (!app.overlayMode && ch._chart) {
        ch._chart.canvas.parentElement.style.display = ch.enabled ? 'block' : 'none';
        if (ch.enabled && app.globalZoom.tStart !== null) {
          ch._chart.zoom.tStart = app.globalZoom.tStart;
          ch._chart.zoom.tEnd = app.globalZoom.tEnd;
        }
      }
      document.querySelectorAll(`[data-ch="${ch.chNumber}"]`).forEach(el => el.classList.toggle('dim', !ch.enabled));
      requestAnimationFrame(() => drawAllCharts());
    });

    item.querySelector('.ch-cfg-btn').addEventListener('click', (e) => { e.stopPropagation(); openChCfgModal(idx); });
    const delBtn = item.querySelector('.ch-del-btn');
    if (delBtn) {
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        wf.channels.splice(idx, 1);
        wf.nWaveforms = wf.channels.length;
        if (app.fftChannelIdx >= wf.channels.length) app.fftChannelIdx = 0;
        rebuildChartsAndLegend();
        populateSidebar(wf);
        drawAllCharts();
        updateFooterInfo();
      });
    }
    legend.appendChild(item);
  });

  populateChannelSelectors(wf);
}

function populateSidebar(wf) {
  const setVal = (id, text) => {
    const el = $(id);
    if (!el) return;
    el.textContent = text || '-';
    el.classList.toggle('placeholder', !text || text === '-');
  };

  setVal('fmtFormat', wf.format ? wf.format.name : '-');
  setVal('fmtModel', wf.model || '-');
  setVal('fmtSerial', wf.serial || '-');
  setVal('fmtDate', [wf.date, wf.time].filter(Boolean).join(' ') || '-');
  setVal('fmtSize', formatBytes(wf.fileSize || 0));

  setVal('acqRate', formatSampleRate(wf.sampleRate));
  setVal('acqInterval', formatTime(wf.sampleInterval));
  setVal('acqChannels', String(wf.channels.length));
  setVal('acqSamples', wf.nSamples.toLocaleString());
  setVal('acqDuration', formatTime(wf.duration));

  const outRow = $('outlierRow');
  if (outRow) outRow.style.display = wf.supportsOutlierFilter ? 'flex' : 'none';

  const tbody = $('statsTbody');
  const tTbody = $('timingTbody');
  tbody.innerHTML = '';
  tTbody.innerHTML = '';

  for (const ch of wf.channels) {
    const color = getChColor(ch.chNumber);
    const tr = document.createElement('tr');
    tr.dataset.ch = ch.chNumber;
    if (!ch.enabled) tr.classList.add('dim');
    tr.innerHTML = `
      <td><span class="swatch" style="background:${color}"></span>${ch.name}</td>
      <td class="s-min">-</td><td class="s-max">-</td><td class="s-p2p">-</td>
      <td class="s-mean">-</td><td class="s-rms">-</td><td class="s-std">-</td>
    `;
    tbody.appendChild(tr);

    const tr2 = document.createElement('tr');
    tr2.dataset.ch = ch.chNumber;
    if (!ch.enabled) tr2.classList.add('dim');
    tr2.innerHTML = `
      <td><span class="swatch" style="background:${color}"></span>${ch.name}</td>
      <td class="t-freq">-</td><td class="t-duty">-</td><td class="t-rise">-</td><td class="t-fall">-</td>
    `;
    tTbody.appendChild(tr2);
  }
}

// ============================================================
// ZOOM, CURSORS & FFT REDRAW
// ============================================================

function initCursorsForNewWaveform(useVisibleWindow = false) {
  const wf = app.waveform;
  if (!wf) return;
  let i0 = 0, i1 = wf.nSamples - 1;
  if (useVisibleWindow) {
    const z = getCurrentGlobalZoom({ tStart: 0, tEnd: wf.nSamples });
    i0 = Math.max(0, Math.floor(z.tStart));
    i1 = Math.min(wf.nSamples - 1, Math.ceil(z.tEnd));
  }
  const span = Math.max(2, i1 - i0);
  app.cursors.t1Idx = Math.round(i0 + span * 0.25);
  app.cursors.t2Idx = Math.round(i0 + span * 0.75);
}

function updateCursorReadout() {
  const wf = app.waveform;
  if (!wf || !app.cursors.enabled) return;
  const dt = wf.sampleInterval;
  const z = getCurrentGlobalZoom({ tStart: 0, tEnd: wf.nSamples });
  const i0 = Math.max(0, Math.floor(z.tStart));
  const i1 = Math.min(wf.nSamples, Math.ceil(z.tEnd));
  const tSpan = Math.max(dt, (i1 - i0) * dt);
  const isAbs = app.timeAxisMode === 'absolute';
  const origin = isAbs ? (wf.tOrigin || 0) : 0;

  const t1Sec = isAbs ? (origin + app.cursors.t1Idx * dt) : ((app.cursors.t1Idx - i0) * dt);
  const t2Sec = isAbs ? (origin + app.cursors.t2Idx * dt) : ((app.cursors.t2Idx - i0) * dt);
  const deltaT = Math.abs(app.cursors.t2Idx - app.cursors.t1Idx) * dt;

  const fmt = makeTimeFormatter(Math.max(Math.abs(t1Sec), Math.abs(t2Sec), tSpan), Math.max(dt, tSpan / 100), 2, true);
  $('curT1').textContent = fmt(t1Sec);
  $('curT2').textContent = fmt(t2Sec);
  $('curDt').textContent = formatTime(deltaT);
  $('curFreq').textContent = deltaT > 0 ? formatFreq(1 / deltaT) : '-';

  const tbody = $('cursorTbody');
  tbody.innerHTML = '';
  for (const ch of wf.channels) {
    if (!ch.enabled) continue;
    const v1 = getChannelDisplayValue(ch, Math.max(0, Math.min(ch.samples.length - 1, app.cursors.t1Idx)));
    const v2 = getChannelDisplayValue(ch, Math.max(0, Math.min(ch.samples.length - 1, app.cursors.t2Idx)));
    const dv = (Number.isFinite(v1) && Number.isFinite(v2)) ? (v2 - v1) : NaN;
    const u = ch.unit ? ' ' + ch.unit : '';
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><span class="swatch" style="background:${getChColor(ch.chNumber)}"></span>${ch.name}</td>
      <td>${Number.isFinite(v1) ? formatAxisNumber(v1) + u : '-'}</td>
      <td>${Number.isFinite(v2) ? formatAxisNumber(v2) + u : '-'}</td>
      <td>${Number.isFinite(dv) ? (dv >= 0 ? '+' : '') + formatAxisNumber(dv) + u : '-'}</td>
    `;
    tbody.appendChild(tr);
  }
}

function getCurrentGlobalZoom(fallback) {
  if (app.globalZoom && Number.isFinite(app.globalZoom.tStart) && Number.isFinite(app.globalZoom.tEnd)) {
    return app.globalZoom;
  }
  return fallback || { tStart: 0, tEnd: app.waveform ? app.waveform.nSamples : 0 };
}

function updateTimeReadout(tStart, tEnd) {
  const wf = app.waveform;
  if (!wf) return;
  const dt = wf.sampleInterval;
  const tSpan = (tEnd - tStart) * dt;
  if (app.timeAxisMode === 'absolute') {
    const a = (wf.tOrigin || 0) + tStart * dt;
    const b = (wf.tOrigin || 0) + tEnd * dt;
    const fmt = makeTimeFormatter(Math.max(Math.abs(a), Math.abs(b), tSpan), tSpan / 4, 2, true);
    $('timeReadout').textContent = `${fmt(a)} ~ ${fmt(b)} (Δ${formatTime(tSpan)})`;
  } else {
    const fmt = makeTimeFormatter(tSpan, tSpan / 4, 2, false);
    $('timeReadout').textContent = `0 - ${fmt(tSpan)}`;
  }
}

function drawFFTIfVisible() {
  if (!app.fftVisible || !app.waveform) return;
  const canvas = $('fftCanvas');
  if (!canvas) return;
  if (!app.fftChart) app.fftChart = new FFTChart(canvas);
  const ch = app.waveform.channels[app.fftChannelIdx] || app.waveform.channels[0];
  if (!ch) return;
  const z = getCurrentGlobalZoom({ tStart: 0, tEnd: app.waveform.nSamples });
  const i0 = Math.max(0, Math.floor(z.tStart));
  const i1 = Math.min(app.waveform.nSamples, Math.ceil(z.tEnd));
  const res = app.fftChart.draw(ch, i0, i1, $('fftWinSelect').value, $('fftScaleSelect').value);
  $('fftPeakInfo').textContent = res
    ? `峰值: ${formatFreq(res.peakFreq)} (${res.peakDb.toFixed(1)} dB) · N=${res.N}`
    : '峰值: 点数不足';
}

function drawAllCharts() {
  if (!app.waveform) return;
  for (const chart of app.charts) {
    if (chart.isOverlay || (chart.channel && chart.channel.enabled)) chart.draw();
  }
  drawFFTIfVisible();
  drawXYIfVisible();
}

function syncGlobalZoom(newTStart, newTEnd) {
  app.globalZoom = { tStart: newTStart, tEnd: newTEnd };
  for (const chart of app.charts) {
    chart.zoom.tStart = newTStart;
    chart.zoom.tEnd = newTEnd;
  }
  updateTimeReadout(newTStart, newTEnd);
  drawAllCharts();
}

function setFullZoom() {
  if (!app.waveform) return;
  syncGlobalZoom(0, app.waveform.nSamples);
  $('btnFullZoom').classList.add('active');
}

function jumpToSampleIndex(idx, windowSpan) {
  const wf = app.waveform;
  if (!wf) return;
  const cur = getCurrentGlobalZoom({ tStart: 0, tEnd: wf.nSamples });
  const span = windowSpan || Math.min(wf.nSamples, Math.max(200, Math.min(cur.tEnd - cur.tStart, Math.floor(wf.nSamples * 0.08))));
  let start = Math.max(0, idx - span / 2);
  let end = Math.min(wf.nSamples, start + span);
  if (end - start < span) start = Math.max(0, end - span);
  syncGlobalZoom(start, end);
  $('btnFullZoom').classList.remove('active');
}

let _resizeRafId = 0;
function resizeChartsSoon() {
  if (_resizeRafId) return;
  _resizeRafId = requestAnimationFrame(() => {
    _resizeRafId = 0;
    for (const chart of app.charts) chart.resize();
    drawFFTIfVisible();
    drawXYIfVisible();
  });
}

function syncXyChannelSelects() {
  const wf = app.waveform;
  const selX = $('xyChX');
  const selY = $('xyChY');
  if (!wf || !selX || !selY) return;
  const opts = wf.channels.map((ch, idx) => `<option value="${idx}">${ch.name}</option>`).join('');
  selX.innerHTML = opts;
  selY.innerHTML = opts;
  app.xyChX = Math.min(app.xyChX, wf.channels.length - 1);
  app.xyChY = Math.min(wf.channels.length > 1 ? Math.max(1, app.xyChY) : 0, wf.channels.length - 1);
  selX.value = String(app.xyChX);
  selY.value = String(app.xyChY);
}

function toggleXyPanel() {
  if (!app.waveform) return;
  app.xyVisible = !app.xyVisible;
  if ($('btnXy')) $('btnXy').classList.toggle('active', app.xyVisible);
  if ($('xyPanel')) $('xyPanel').style.display = app.xyVisible ? 'flex' : 'none';
  syncXyChannelSelects();
  updateToolbarMenuBadges();
  resizeChartsSoon();
}

function drawXYIfVisible() {
  if (!app.xyVisible || !app.waveform) return;
  const canvas = $('xyCanvas');
  if (!canvas || !canvas.parentElement) return;
  const wf = app.waveform;
  const chX = wf.channels[app.xyChX] || wf.channels[0];
  const chY = wf.channels[app.xyChY] || wf.channels[Math.min(1, wf.channels.length - 1)];
  if (!chX || !chY) return;

  const rect = canvas.parentElement.getBoundingClientRect();
  const cssW = Math.max(1, Math.round(rect.width));
  const cssH = Math.max(1, Math.round(rect.height));
  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const dark = isDarkTheme();
  ctx.fillStyle = dark ? '#0d1117' : '#ffffff';
  ctx.fillRect(0, 0, cssW, cssH);

  const z = getCurrentGlobalZoom({ tStart: 0, tEnd: wf.nSamples });
  const i0 = Math.max(0, Math.floor(z.tStart));
  const i1 = Math.min(wf.nSamples, Math.ceil(z.tEnd));
  const total = i1 - i0;
  if (total < 2) return;
  const step = Math.max(1, Math.floor(total / 8000));

  let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
  const ptsX = [];
  const ptsY = [];
  for (let i = i0; i < i1; i += step) {
    const vx = getChannelDisplayValue(chX, i);
    const vy = getChannelDisplayValue(chY, i);
    if (!Number.isFinite(vx) || !Number.isFinite(vy)) continue;
    if (vx < xMin) xMin = vx;
    if (vx > xMax) xMax = vx;
    if (vy < yMin) yMin = vy;
    if (vy > yMax) yMax = vy;
    ptsX.push(vx);
    ptsY.push(vy);
  }
  if (ptsX.length < 2) return;
  const xSpan = (xMax - xMin) || 1;
  const ySpan = (yMax - yMin) || 1;
  const padL = 44, padR = 16, padT = 10, padB = 22;
  const plotW = Math.max(1, cssW - padL - padR);
  const plotH = Math.max(1, cssH - padT - padB);

  // Grid + axes
  ctx.strokeStyle = dark ? '#1f2937' : '#f1f1f4';
  ctx.lineWidth = 1;
  for (let g = 0; g <= 4; g++) {
    const gx = padL + (plotW * g) / 4;
    const gy = padT + (plotH * g) / 4;
    ctx.beginPath(); ctx.moveTo(gx, padT); ctx.lineTo(gx, padT + plotH); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(padL, gy); ctx.lineTo(padL + plotW, gy); ctx.stroke();
  }
  ctx.strokeStyle = dark ? '#38bdf8' : '#3b82f6';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  for (let k = 0; k < ptsX.length; k++) {
    const px = padL + ((ptsX[k] - xMin) / xSpan) * plotW;
    const py = padT + (1 - (ptsY[k] - yMin) / ySpan) * plotH;
    if (k === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.stroke();

  ctx.fillStyle = dark ? '#94a3b8' : '#71717a';
  ctx.font = '10px JetBrains Mono, monospace';
  ctx.fillText(`${chY.name}: ${yMax.toPrecision(3)}`, 4, padT + 9);
  ctx.fillText(`${yMin.toPrecision(3)}`, 4, padT + plotH);
  ctx.fillText(`${chX.name}: ${xMin.toPrecision(3)} → ${xMax.toPrecision(3)}`, padL, cssH - 6);
  if ($('xyInfo')) $('xyInfo').textContent = `${chX.name} vs ${chY.name} · ${ptsX.length.toLocaleString()} pts`;
}

function lockReferenceTrace() {
  const wf = app.waveform;
  if (!wf || wf.channels.length === 0) return;
  const src = wf.channels.find(c => c.enabled && !c.isRef) || wf.channels[0];
  const snapSamples = new Float32Array(src.samples.length);
  for (let i = 0; i < src.samples.length; i++) snapSamples[i] = getChannelDisplayValue(src, i);
  const st = computeStatsFromArray(snapSamples);
  const refCh = {
    name: `Ref:${src.name}`,
    chNumber: wf.channels.length + 1,
    unit: src.unit || 'V',
    kind: src.kind || 'analog',
    scale: 1,
    offset: 0,
    samples: snapSamples,
    min: st.min,
    max: st.max,
    mean: st.mean,
    std: st.std,
    xIncrement: src.sampleInterval,
    sampleInterval: src.sampleInterval,
    enabled: true,
    isRef: true,
  };
  wf.channels.push(refCh);
  wf.nWaveforms = wf.channels.length;
  syncXyChannelSelects();
  rebuildChartsAndLegend();
  populateSidebar(wf);
  drawAllCharts();
  showToast(`已锁定参考波形 ${refCh.name}（紫色虚线）`, 'ok');
}

function saveSessionFile() {
  if (!app.waveform) return;
  try {
    const snap = buildSessionSnapshot(app);
    const json = JSON.stringify(snap, null, 2);
    const base = (app.fileName || 'waveform').replace(/\.[^.]+$/, '');
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${base}.wvproj`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    autoSaveSessionToStorage(app);
    showToast(`已保存工作区 ${base}.wvproj`, 'ok');
  } catch (err) {
    showToast(err.message || '保存工作区失败', 'err');
  }
}

async function importSessionFromFile(file) {
  if (!file) return;
  if (!app.waveform) {
    showToast('请先打开对应的波形文件，再加载 .wvproj 工作区配置', 'err');
    return;
  }
  try {
    const text = await file.text();
    const snap = JSON.parse(text);
    if (!applySessionSnapshotToWaveform(app.waveform, app, snap)) {
      throw new Error('无效的 .wvproj 工作区文件');
    }
    for (const dec of app.decoders) executeDecoder(dec);
    syncXyChannelSelects();
    rebuildChartsAndLegend();
    populateSidebar(app.waveform);
    renderMarkersList();
    renderDecoderPanel();
    drawAllCharts();
    autoSaveSessionToStorage(app);
    showToast(`已应用工作区配置（${file.name}）`, 'ok');
  } catch (err) {
    showToast(err.message || '加载工作区失败', 'err');
  }
}

// ============================================================
// TOOLBAR TOGGLES & EVENT SEARCH / PROTOCOL DECODE / MARKERS
// ============================================================

function closeAllDropdowns() {
  document.querySelectorAll('.dropdown.open').forEach((el) => {
    el.classList.remove('open');
    const trig = el.querySelector('.dropdown-trigger');
    if (trig) trig.setAttribute('aria-expanded', 'false');
    const menu = el.querySelector('.dropdown-menu');
    if (menu) {
      menu.style.left = '';
      menu.style.right = '';
      menu.style.maxHeight = '';
      menu.style.overflowY = '';
    }
  });
}

function positionDropdownMenu(wrap) {
  const menu = wrap && wrap.querySelector('.dropdown-menu');
  if (!menu) return;
  menu.style.left = '0px';
  menu.style.right = 'auto';
  const margin = 8;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const parentRect = wrap.getBoundingClientRect();
  const menuRect = menu.getBoundingClientRect();

  let targetLeft = parentRect.left;
  if (targetLeft + menuRect.width > vw - margin) {
    targetLeft = vw - margin - menuRect.width;
  }
  if (targetLeft < margin) {
    targetLeft = margin;
  }
  menu.style.left = Math.round(targetLeft - parentRect.left) + 'px';

  const availH = vh - parentRect.bottom - 14;
  if (availH > 120 && menuRect.height > availH) {
    menu.style.maxHeight = Math.floor(availH) + 'px';
    menu.style.overflowY = 'auto';
  }
}

function updateToolbarMenuBadges() {
  const viewCount =
    (app.yLocked ? 1 : 0) +
    (app.overlayMode ? 1 : 0) +
    (app.overlayMode && app.overlayNormalized ? 1 : 0) +
    (app.timeAxisMode === 'absolute' ? 1 : 0);
  const vBadge = $('viewMenuBadge');
  const vBtn = $('btnViewMenu');
  if (vBadge && vBtn) {
    vBadge.textContent = String(viewCount);
    vBadge.style.display = viewCount > 0 ? 'inline-flex' : 'none';
    vBtn.classList.toggle('active', viewCount > 0);
  }

  const analysisCount =
    (app.fftVisible ? 1 : 0) +
    (app.searchVisible ? 1 : 0) +
    (app.decodeVisible ? 1 : 0);
  const aBadge = $('analysisMenuBadge');
  const aBtn = $('btnAnalysisMenu');
  if (aBadge && aBtn) {
    aBadge.textContent = String(analysisCount);
    aBadge.style.display = analysisCount > 0 ? 'inline-flex' : 'none';
    aBtn.classList.toggle('active', analysisCount > 0);
  }
}

function toggleYLock() {
  if (!app.waveform) return;
  app.yLocked = !app.yLocked;
  $('btnLockY').classList.toggle('active', app.yLocked);
  for (const chart of app.charts) {
    chart.lockedYRange = (app.yLocked && chart._lastYRange) ? { ...chart._lastYRange } : null;
  }
  updateToolbarMenuBadges();
  drawAllCharts();
}

function toggleOverlayMode() {
  if (!app.waveform) return;
  app.overlayMode = !app.overlayMode;
  $('btnOverlay').classList.toggle('active', app.overlayMode);
  $('btnNormalize').style.display = app.overlayMode ? 'flex' : 'none';
  updateToolbarMenuBadges();
  rebuildChartsAndLegend();
  drawAllCharts();
}

function toggleOverlayNormalize() {
  if (!app.waveform || !app.overlayMode) return;
  app.overlayNormalized = !app.overlayNormalized;
  $('btnNormalize').classList.toggle('active', app.overlayNormalized);
  updateToolbarMenuBadges();
  drawAllCharts();
}

function toggleTimeAxisMode() {
  if (!app.waveform) return;
  app.timeAxisMode = app.timeAxisMode === 'relative' ? 'absolute' : 'relative';
  const isAbs = app.timeAxisMode === 'absolute';
  $('btnTimeMode').classList.toggle('active', isAbs);
  updateToolbarMenuBadges();
  const z = getCurrentGlobalZoom({ tStart: 0, tEnd: app.waveform.nSamples });
  updateTimeReadout(z.tStart, z.tEnd);
  drawAllCharts();
  updateCursorReadout();
}

function toggleFFT() {
  if (!app.waveform) return;
  app.fftVisible = !app.fftVisible;
  $('btnFft').classList.toggle('active', app.fftVisible);
  $('fftPanel').style.display = app.fftVisible ? 'flex' : 'none';
  updateToolbarMenuBadges();
  resizeChartsSoon();
}

function toggleSearchBar() {
  if (!app.waveform) return;
  app.searchVisible = !app.searchVisible;
  $('btnSearch').classList.toggle('active', app.searchVisible);
  $('searchBar').style.display = app.searchVisible ? 'flex' : 'none';
  if (app.searchVisible) {
    const chIdx = parseInt($('searchChSelect').value, 10) || 0;
    const ch = app.waveform.channels[chIdx];
    if (ch && !$('searchThreshold').value) {
      $('searchThreshold').value = ((ch.min + ch.max) * 0.5).toPrecision(4);
    }
  }
  updateToolbarMenuBadges();
  resizeChartsSoon();
}

function runEventSearch() {
  const wf = app.waveform;
  if (!wf) return;
  const chIdx = parseInt($('searchChSelect').value, 10) || 0;
  const mode = $('searchModeSelect').value;
  const thr = parseFloat($('searchThreshold').value);
  const ch = wf.channels[chIdx];
  if (!ch) return;
  const matches = searchWaveformEvents(ch, { mode, threshold: Number.isFinite(thr) ? thr : undefined });
  app.search = { channelIdx: chIdx, mode, threshold: thr, matches, currentIdx: matches.length ? 0 : -1 };
  $('searchCount').textContent = matches.length ? `1 / ${matches.length}` : '0 处';
  if (matches.length > 0) jumpToSampleIndex(matches[0]);
  else drawAllCharts();
}

function stepSearchMatch(dir) {
  const m = app.search.matches;
  if (!m.length) return;
  app.search.currentIdx = (app.search.currentIdx + dir + m.length) % m.length;
  $('searchCount').textContent = `${app.search.currentIdx + 1} / ${m.length}`;
  jumpToSampleIndex(m[app.search.currentIdx]);
}

function switchRightAsideTab(tab) {
  app.rightTab = tab === 'decode' ? 'decode' : 'measure';
  const isDec = app.rightTab === 'decode';
  if ($('tabAsideMeasure')) $('tabAsideMeasure').classList.toggle('active', !isDec);
  if ($('tabAsideDecode')) $('tabAsideDecode').classList.toggle('active', isDec);
  if ($('paneAsideMeasure')) $('paneAsideMeasure').classList.toggle('active', !isDec);
  if ($('paneAsideDecode')) $('paneAsideDecode').classList.toggle('active', isDec);
}

function formatSingleByteRadix(v, radix = 'hex') {
  const b = v & 0xFF;
  if (radix === 'ascii') {
    if (b === 0x0D) return '\\r';
    if (b === 0x0A) return '\\n';
    if (b === 0x09) return '\\t';
    if (b >= 0x20 && b <= 0x7E) return `'${String.fromCharCode(b)}'`;
    return '0x' + b.toString(16).toUpperCase().padStart(2, '0');
  }
  if (radix === 'dec') return String(b);
  if (radix === 'bin') return '0b' + b.toString(2).padStart(8, '0');
  return '0x' + b.toString(16).toUpperCase().padStart(2, '0');
}

function formatDecodedFrameText(frame, radix = 'hex') {
  if (!frame) return '';
  if (frame.kind === 'ctrl' || frame.value === undefined) return frame.label || '';
  if (frame.protocol === 'I2C' && frame.label && frame.label.includes(':')) {
    return frame.label.replace(/\s+(ACK|NACK)$/, '');
  }
  if (frame.protocol === 'SPI' && frame.mosi !== undefined && frame.miso !== undefined) {
    return `M:${formatSingleByteRadix(frame.mosi, radix)} S:${formatSingleByteRadix(frame.miso, radix)}`;
  }
  const v = frame.value & 0xFF;
  const base = formatSingleByteRadix(v, radix);
  if (radix === 'hex' && v >= 0x20 && v <= 0x7E) {
    return `${base} '${String.fromCharCode(v)}'`;
  }
  return base;
}

function syncDecodeProtoFields() {
  const p = $('decodeProto') ? $('decodeProto').value : 'uart';
  const isUart = p === 'uart';
  const isCan = p === 'can';
  const isSpi = p === 'spi';
  const isI2s = p === 'i2s';
  const isOneWire = p === 'onewire';
  const ch1Names = { uart: 'TX 通道', i2c: 'SCL 通道', spi: 'SCLK 通道', can: 'CAN 通道', i2s: 'BCLK 通道', onewire: 'DQ 通道' };
  if ($('decodeCh1Label')) $('decodeCh1Label').textContent = ch1Names[p] || '通道 1';

  const needCh2 = p === 'i2c' || isSpi || isI2s;
  const ch2Names = { i2c: 'SDA 通道', spi: 'MOSI 通道', i2s: 'WS/LRCLK' };
  if ($('decodeCh2Label')) {
    $('decodeCh2Label').textContent = ch2Names[p] || '通道 2';
    $('decodeCh2Label').style.display = needCh2 ? 'block' : 'none';
  }
  if ($('decodeCh2')) $('decodeCh2').style.display = needCh2 ? 'block' : 'none';

  const needCh3 = isSpi || isI2s;
  if ($('decodeCh3Label')) {
    $('decodeCh3Label').textContent = isI2s ? 'SD 数据' : 'MISO 通道';
    $('decodeCh3Label').style.display = needCh3 ? 'block' : 'none';
  }
  if ($('decodeCh3')) $('decodeCh3').style.display = needCh3 ? 'block' : 'none';

  if ($('decodeCh4Label')) $('decodeCh4Label').style.display = isSpi ? 'block' : 'none';
  if ($('decodeCh4')) $('decodeCh4').style.display = isSpi ? 'block' : 'none';
  if ($('decodeSpiModeLabel')) $('decodeSpiModeLabel').style.display = isSpi ? 'block' : 'none';
  if ($('decodeSpiMode')) $('decodeSpiMode').style.display = isSpi ? 'block' : 'none';

  const needBaud = isUart || isCan;
  if ($('decodeBaudLabel')) {
    $('decodeBaudLabel').textContent = isCan ? '波特率 (bps)' : '波特率';
    $('decodeBaudLabel').style.display = needBaud ? 'block' : 'none';
  }
  if ($('decodeBaud')) {
    $('decodeBaud').style.display = needBaud ? 'block' : 'none';
    if (isCan && $('decodeBaud').value === '115200') $('decodeBaud').value = '500000';
    else if (isUart && $('decodeBaud').value === '500000') $('decodeBaud').value = '115200';
  }
  void isOneWire;
}

function openDecoderConfig(decoderId = null) {
  if (!app.waveform) {
    showToast('请先加载波形文件', 'err');
    return;
  }
  app.editingDecoderId = decoderId;
  const existing = decoderId ? app.decoders.find(d => d.id === decoderId) : null;
  if (existing) {
    $('decodeProto').value = existing.protocol;
    $('decodeCh1').value = String(existing.ch1Idx);
    $('decodeCh2').value = String(existing.ch2Idx !== undefined ? existing.ch2Idx : -1);
    if ($('decodeCh3')) $('decodeCh3').value = String(existing.ch3Idx !== undefined ? existing.ch3Idx : -1);
    if ($('decodeCh4')) $('decodeCh4').value = String(existing.ch4Idx !== undefined ? existing.ch4Idx : -1);
    if ($('decodeSpiMode')) $('decodeSpiMode').value = String(existing.spiMode || 0);
    $('decodeBaud').value = String(existing.baudRate || 115200);
    $('decodeRadix').value = existing.radix || 'hex';
    $('decodeThreshold').value = Number.isFinite(existing.threshold) ? String(existing.threshold) : '';
  } else {
    $('decodeProto').value = 'uart';
    const digIdx = app.waveform.channels.findIndex(c => c.kind === 'digital');
    $('decodeCh1').value = String(digIdx >= 0 ? digIdx : 0);
    $('decodeCh2').value = String(app.waveform.channels.length > 1 ? 1 : -1);
    if ($('decodeCh3')) $('decodeCh3').value = '-1';
    if ($('decodeCh4')) $('decodeCh4').value = '-1';
    if ($('decodeSpiMode')) $('decodeSpiMode').value = '0';
    $('decodeBaud').value = '115200';
    $('decodeRadix').value = 'hex';
    $('decodeThreshold').value = '';
  }
  syncDecodeProtoFields();
  $('decConfigBox').style.display = 'flex';
}

function executeDecoder(dec) {
  const wf = app.waveform;
  if (!wf) { dec.frames = []; return; }
  const ch1 = wf.channels[dec.ch1Idx] || null;
  const ch2 = (dec.ch2Idx >= 0) ? (wf.channels[dec.ch2Idx] || null) : null;
  const ch3 = (dec.ch3Idx >= 0) ? (wf.channels[dec.ch3Idx] || null) : null;
  const ch4 = (dec.ch4Idx >= 0) ? (wf.channels[dec.ch4Idx] || null) : null;
  const opts = {};
  if (Number.isFinite(dec.threshold)) opts.threshold = dec.threshold;
  if (dec.protocol === 'uart') {
    opts.baudRate = dec.baudRate || 115200;
    dec.frames = decodeUART(ch1, opts);
    dec.channelIdx = dec.ch1Idx;
  } else if (dec.protocol === 'i2c') {
    dec.frames = decodeI2C(ch1, ch2, opts);
    dec.channelIdx = dec.ch2Idx >= 0 ? dec.ch2Idx : dec.ch1Idx;
  } else if (dec.protocol === 'spi') {
    const mode = parseInt(dec.spiMode, 10) || 0;
    opts.cpol = (mode >> 1) & 1;
    opts.cpha = mode & 1;
    opts.misoCh = ch3;
    dec.frames = decodeSPI(ch1, ch2, ch4, opts);
    dec.channelIdx = dec.ch2Idx >= 0 ? dec.ch2Idx : (dec.ch3Idx >= 0 ? dec.ch3Idx : dec.ch1Idx);
  } else if (dec.protocol === 'can') {
    opts.baudRate = dec.baudRate || 500000;
    dec.frames = decodeCAN(ch1, opts);
    dec.channelIdx = dec.ch1Idx;
  } else if (dec.protocol === 'i2s') {
    dec.frames = decodeI2S(ch1, ch2, ch3, opts);
    dec.channelIdx = dec.ch3Idx >= 0 ? dec.ch3Idx : dec.ch1Idx;
  } else if (dec.protocol === 'onewire') {
    dec.frames = decodeOneWire(ch1, opts);
    dec.channelIdx = dec.ch1Idx;
  } else {
    dec.frames = [];
  }
}

function toggleDecodeBar() {
  if (!app.waveform) return;
  const mainEl = document.querySelector('main');
  const rightCollapsed = mainEl && mainEl.classList.contains('right-collapsed');
  if (rightCollapsed || app.rightTab !== 'decode') {
    if (mainEl) {
      mainEl.classList.remove('right-collapsed');
      if (isMobileViewport()) {
        mainEl.classList.add('left-collapsed');
        $('btnToggleLeft').classList.remove('active');
      }
      $('btnToggleRight').classList.add('active');
      syncMobileDrawerBackdrop();
    }
    switchRightAsideTab('decode');
    if (app.decoders.length === 0) openDecoderConfig(null);
    resizeChartsSoon();
  } else {
    switchRightAsideTab('measure');
  }
  app.decodeVisible = app.decoders.length > 0;
  $('btnDecode').classList.toggle('active', app.decodeVisible);
  updateToolbarMenuBadges();
}

function runProtocolDecode() {
  const wf = app.waveform;
  if (!wf) return;
  const proto = $('decodeProto').value;
  const ch1Idx = parseInt($('decodeCh1').value, 10) || 0;
  const ch2Idx = parseInt($('decodeCh2').value, 10);
  const ch3Idx = $('decodeCh3') ? parseInt($('decodeCh3').value, 10) : -1;
  const ch4Idx = $('decodeCh4') ? parseInt($('decodeCh4').value, 10) : -1;
  const spiMode = $('decodeSpiMode') ? (parseInt($('decodeSpiMode').value, 10) || 0) : 0;
  const baudRate = parseFloat($('decodeBaud').value) || 115200;
  const radix = $('decodeRadix').value || 'hex';
  const thrRaw = $('decodeThreshold').value.trim();
  const threshold = thrRaw === '' ? NaN : parseFloat(thrRaw);

  if (proto === 'i2c' && !(ch2Idx >= 0)) {
    showToast('I2C 解码需要选择 SDA 通道', 'err');
    return;
  }
  if (proto === 'spi' && !(ch2Idx >= 0) && !(ch3Idx >= 0)) {
    showToast('SPI 解码请至少选择 MOSI 或 MISO 通道之一', 'err');
    return;
  }
  if (proto === 'i2s' && (!(ch2Idx >= 0) || !(ch3Idx >= 0))) {
    showToast('I2S 解码需要同时选择 BCLK、WS 和 SD 通道', 'err');
    return;
  }

  let target = app.editingDecoderId ? app.decoders.find(d => d.id === app.editingDecoderId) : null;
  if (target) {
    target.protocol = proto;
    target.ch1Idx = ch1Idx;
    target.ch2Idx = Number.isFinite(ch2Idx) ? ch2Idx : -1;
    target.ch3Idx = Number.isFinite(ch3Idx) ? ch3Idx : -1;
    target.ch4Idx = Number.isFinite(ch4Idx) ? ch4Idx : -1;
    target.spiMode = spiMode;
    target.baudRate = baudRate;
    target.radix = radix;
    target.threshold = threshold;
  } else {
    target = {
      id: Date.now() + Math.random(),
      seq: app.decoderSeq++,
      protocol: proto,
      ch1Idx,
      ch2Idx: Number.isFinite(ch2Idx) ? ch2Idx : -1,
      ch3Idx: Number.isFinite(ch3Idx) ? ch3Idx : -1,
      ch4Idx: Number.isFinite(ch4Idx) ? ch4Idx : -1,
      spiMode,
      channelIdx: ch1Idx,
      baudRate,
      threshold,
      radix,
      frames: [],
    };
    app.decoders.push(target);
  }
  executeDecoder(target);
  app.editingDecoderId = null;
  $('decConfigBox').style.display = 'none';
  app.decodeVisible = app.decoders.length > 0;
  $('btnDecode').classList.toggle('active', app.decodeVisible);
  updateToolbarMenuBadges();
  renderDecoderPanel();

  if (target.frames.length > 0) {
    app.decodeSelected = { decoderId: target.id, frameIdx: 0 };
    const f0 = target.frames[0];
    const fLast = target.frames[Math.min(target.frames.length - 1, 5)];
    jumpToSampleIndex(f0.startIdx, Math.max(400, (fLast.endIdx - f0.startIdx) * 1.6));
    renderDecodedResultsTable();
    showToast(`${proto.toUpperCase()} 解码完成：共 ${target.frames.length} 帧`, 'ok');
  } else {
    drawAllCharts();
    showToast(`${proto.toUpperCase()} 未解码到有效帧，请检查通道/波特率/阈值`, 'err');
  }
}

function renderDecoderPanel() {
  const listEl = $('decoderList');
  const badgeEl = $('decodeTabBadge');
  if (!listEl) return;

  const filterQ = ($('decFilterInput') ? $('decFilterInput').value : '').trim().toLowerCase();
  if (badgeEl) {
    badgeEl.textContent = String(app.decoders.length);
    badgeEl.style.display = app.decoders.length > 0 ? 'inline-flex' : 'none';
  }
  app.decodeVisible = app.decoders.length > 0;
  if ($('btnDecode')) $('btnDecode').classList.toggle('active', app.decodeVisible);
  updateToolbarMenuBadges();

  listEl.innerHTML = '';
  const visible = app.decoders.filter((d) => {
    if (!filterQ) return true;
    const chName = (app.waveform && app.waveform.channels[d.channelIdx]) ? app.waveform.channels[d.channelIdx].name : '';
    return `${d.seq}:${d.protocol} ${chName}`.toLowerCase().includes(filterQ);
  });

  if (visible.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'dec-empty';
    empty.textContent = app.decoders.length === 0
      ? '点击上方「＋」添加 UART / I2C / SPI 解码器'
      : '无匹配解码器';
    listEl.appendChild(empty);
  } else {
    for (const dec of visible) {
      const row = document.createElement('div');
      row.className = 'dec-row';

      const btnCfg = document.createElement('button');
      btnCfg.type = 'button';
      btnCfg.className = 'dec-row-btn';
      btnCfg.title = '配置解码器参数';
      btnCfg.textContent = '⚙';
      btnCfg.addEventListener('click', () => openDecoderConfig(dec.id));

      const btnDel = document.createElement('button');
      btnDel.type = 'button';
      btnDel.className = 'dec-row-btn del';
      btnDel.title = '移除解码器';
      btnDel.textContent = '✕';
      btnDel.addEventListener('click', () => {
        app.decoders = app.decoders.filter(x => x.id !== dec.id);
        if (app.decodeSelected && app.decodeSelected.decoderId === dec.id) app.decodeSelected = null;
        renderDecoderPanel();
        drawAllCharts();
      });

      const selRadix = document.createElement('select');
      selRadix.className = 'dec-radix-select';
      selRadix.title = '数据显示进制';
      ['hex', 'ascii', 'dec', 'bin'].forEach((r) => {
        const opt = document.createElement('option');
        opt.value = r;
        opt.textContent = r;
        if ((dec.radix || 'hex') === r) opt.selected = true;
        selRadix.appendChild(opt);
      });
      selRadix.addEventListener('change', () => {
        dec.radix = selRadix.value;
        renderDecodedResultsTable();
        drawAllCharts();
      });

      const chNameOf = (idx) => (idx >= 0 && app.waveform && app.waveform.channels[idx]) ? app.waveform.channels[idx].name : null;
      const parts = [chNameOf(dec.ch1Idx)];
      if (dec.protocol !== 'uart') {
        if (chNameOf(dec.ch2Idx)) parts.push(chNameOf(dec.ch2Idx));
        if (dec.protocol === 'spi') {
          if (chNameOf(dec.ch3Idx)) parts.push(chNameOf(dec.ch3Idx));
          if (chNameOf(dec.ch4Idx)) parts.push(chNameOf(dec.ch4Idx));
        }
      }
      const chDesc = parts.filter(Boolean).join('/');
      const lbl = document.createElement('span');
      lbl.className = 'dec-row-label';
      lbl.textContent = `${dec.seq} : ${dec.protocol.toUpperCase()} · ${chDesc}`;
      lbl.title = lbl.textContent;

      const cnt = document.createElement('span');
      cnt.className = 'dec-row-count';
      cnt.textContent = `${dec.frames.length}帧`;

      row.appendChild(btnCfg);
      row.appendChild(btnDel);
      row.appendChild(selRadix);
      row.appendChild(lbl);
      row.appendChild(cnt);
      listEl.appendChild(row);
    }
  }
  renderDecodedResultsTable();
}

function renderDecodedResultsTable() {
  const tbody = $('decResultTbody');
  if (!tbody) return;
  const wf = app.waveform;
  const dt = wf ? wf.sampleInterval : 1;
  const origin = (wf && app.timeAxisMode === 'absolute') ? (wf.tOrigin || 0) : 0;

  const errorsOnly = Boolean($('decErrorsOnly') && $('decErrorsOnly').checked);
  const flat = [];
  for (const dec of app.decoders) {
    const decName = `${dec.seq}:${dec.protocol.toUpperCase()}`;
    for (let fi = 0; fi < dec.frames.length; fi++) {
      const f = dec.frames[fi];
      if (errorsOnly && f.ok !== false) continue;
      const dataText = formatDecodedFrameText(f, dec.radix || 'hex');
      const statusText = f.kind === 'ctrl' && f.ok !== false ? '-' : (f.protocol === 'I2C' ? (f.ok ? 'ACK' : 'NACK') : (f.ok ? 'OK' : 'ERR'));
      flat.push({
        decoderId: dec.id,
        frameIdx: fi,
        decName,
        startIdx: f.startIdx,
        endIdx: f.endIdx,
        timeSec: origin + f.startIdx * dt,
        dataText,
        statusText,
        ok: f.ok !== false,
      });
    }
  }
  flat.sort((a, b) => a.startIdx - b.startIdx);
  app.decodeFlatRows = flat;

  const q = ($('decSearchInput') ? $('decSearchInput').value : '').trim().toLowerCase();
  const matches = [];
  if (q) {
    flat.forEach((r, idx) => {
      if (`${r.decName} ${r.dataText} ${r.statusText}`.toLowerCase().includes(q)) matches.push(idx);
    });
  }
  app.decodeSearchMatches = matches;
  if (app.decodeSearchCur >= matches.length) app.decodeSearchCur = matches.length ? 0 : -1;

  if ($('decMatchCount')) $('decMatchCount').textContent = String(matches.length);
  if ($('decTotalCount')) $('decTotalCount').textContent = `共 ${flat.length} 帧`;

  tbody.innerHTML = '';
  if (flat.length === 0) {
    tbody.innerHTML = '<tr><td colspan="4" class="dec-empty-cell">暂无解码数据</td></tr>';
    return;
  }

  const matchSet = new Set(matches);
  const frag = document.createDocumentFragment();
  for (let i = 0; i < flat.length; i++) {
    const r = flat[i];
    const tr = document.createElement('tr');
    const isSel = app.decodeSelected && app.decodeSelected.decoderId === r.decoderId && app.decodeSelected.frameIdx === r.frameIdx;
    if (matchSet.has(i)) tr.classList.add('dec-row-match');
    if (isSel) tr.classList.add('dec-row-selected');
    tr.dataset.rowIdx = String(i);
    tr.innerHTML = `
      <td>${formatTime(r.timeSec)}</td>
      <td>${r.decName}</td>
      <td>${r.dataText}</td>
      <td class="${r.ok ? 'dec-status-ok' : 'dec-status-err'}">${r.statusText}</td>
    `;
    tr.addEventListener('click', () => {
      app.decodeSelected = { decoderId: r.decoderId, frameIdx: r.frameIdx };
      jumpToSampleIndex(r.startIdx, Math.max(200, (r.endIdx - r.startIdx) * 8));
      renderDecodedResultsTable();
    });
    frag.appendChild(tr);
  }
  tbody.appendChild(frag);
}

function stepDecodeSearch(dir) {
  const m = app.decodeSearchMatches;
  if (!m || m.length === 0) return;
  if (app.decodeSearchCur < 0) app.decodeSearchCur = dir > 0 ? 0 : m.length - 1;
  else app.decodeSearchCur = (app.decodeSearchCur + dir + m.length) % m.length;
  const rowIdx = m[app.decodeSearchCur];
  const r = app.decodeFlatRows[rowIdx];
  if (!r) return;
  app.decodeSelected = { decoderId: r.decoderId, frameIdx: r.frameIdx };
  jumpToSampleIndex(r.startIdx, Math.max(200, (r.endIdx - r.startIdx) * 8));
  renderDecodedResultsTable();
  const tr = $('decResultTbody') && $('decResultTbody').querySelector(`tr[data-row-idx="${rowIdx}"]`);
  if (tr) tr.scrollIntoView({ block: 'nearest' });
}

function locateSelectedDecodeFrame() {
  if (!app.decodeFlatRows || app.decodeFlatRows.length === 0) return;
  let r = null;
  if (app.decodeSelected) {
    r = app.decodeFlatRows.find(x => x.decoderId === app.decodeSelected.decoderId && x.frameIdx === app.decodeSelected.frameIdx);
  }
  if (!r) r = app.decodeFlatRows[0];
  app.decodeSelected = { decoderId: r.decoderId, frameIdx: r.frameIdx };
  jumpToSampleIndex(r.startIdx, Math.max(200, (r.endIdx - r.startIdx) * 8));
  renderDecodedResultsTable();
}

function exportDecodedCsv() {
  if (!app.decodeFlatRows || app.decodeFlatRows.length === 0) {
    showToast('当前没有可导出的解码结果', 'err');
    return;
  }
  const lines = ['time_s,decoder,data,status'];
  for (const r of app.decodeFlatRows) {
    const esc = (s) => '"' + String(s).replace(/"/g, '""') + '"';
    lines.push(`${r.timeSec.toExponential(6)},${esc(r.decName)},${esc(r.dataText)},${esc(r.statusText)}`);
  }
  const blob = new Blob([lines.join('\n') + '\n'], { type: 'text/csv;charset=utf-8' });
  const base = (app.fileName || 'waveform').replace(/\.[^.]+$/, '');
  const outName = `${base}_decoded.csv`;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = outName;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast(`已导出 ${outName}（${app.decodeFlatRows.length} 帧）`, 'ok');
}

function setInteractMode(mode, silent = false) {
  const valid = (mode === 'cursor' || mode === 'marker') ? mode : 'pan';
  app.interactMode = valid;
  if (app.hoverPreview) {
    app.hoverPreview.active = false;
    app.hoverPreview.hoverTarget = null;
  }
  if ($('btnModePan')) $('btnModePan').classList.toggle('active', valid === 'pan');
  if ($('btnModeCursor')) $('btnModeCursor').classList.toggle('active', valid === 'cursor');
  if ($('btnModeMarker')) $('btnModeMarker').classList.toggle('active', valid === 'marker');
  for (const ch of app.charts) {
    if (!ch || !ch.canvas) continue;
    ch.canvas.classList.remove('mode-pan', 'mode-cursor', 'mode-marker');
    ch.canvas.classList.add(`mode-${valid}`);
    ch.canvas.style.cursor = '';
  }
  if (app.waveform) drawAllCharts();
  if (!silent) {
    const hints = {
      pan: '拖动模式：左键平移波形，滚轮缩放，Shift+左键或右键框选放大',
      cursor: '光标模式：移动预览准星与时间，左键拖选放置 T1/T2，整条光标线任意高度可拖动微调',
      marker: '书签模式：移动预览紫色书签线，左键单击直接落下，整条书签线任意高度可拖动微调',
    };
    showToast(hints[valid]);
  }
}

function getNextMarkerLabel() {
  const used = new Set((app.markers || []).map(m => m.label));
  let n = (app.markers ? app.markers.length : 0) + 1;
  while (used.has(`M${n}`)) n++;
  return `M${n}`;
}

function placeMarkerAtIndex(idx) {
  const wf = app.waveform;
  if (!wf) return;
  const clamped = Math.max(0, Math.min(wf.nSamples - 1, Math.round(idx)));
  const text = getNextMarkerLabel();
  app.markers.push({ id: Date.now() + Math.random(), idx: clamped, label: text });
  renderMarkersList();
  drawAllCharts();
  showToast(`已放置书签「${text}」 @ ${formatTime(clamped * wf.sampleInterval)}`, 'ok');
}

function addMarkerAtCurrentPos() {
  if (!app.waveform) return;
  setInteractMode('marker');
}

function deleteMarkerById(id) {
  if (!app.markers || app.markers.length === 0) return false;
  const idx = app.markers.findIndex(m => m.id === id);
  if (idx === -1) return false;
  const [removed] = app.markers.splice(idx, 1);
  if (app.hoverPreview && app.hoverPreview.hoverTarget === ('marker:' + id)) {
    app.hoverPreview.hoverTarget = null;
  }
  renderMarkersList();
  drawAllCharts();
  showToast(`已删除书签「${removed.label}」`);
  return true;
}

function renameMarkerById(id) {
  if (!app.markers) return false;
  const mk = app.markers.find(m => m.id === id);
  if (!mk) return false;
  const next = window.prompt('重命名书签：', mk.label);
  if (next === null) return false;
  const trimmed = next.trim();
  if (!trimmed || trimmed === mk.label) return false;
  mk.label = trimmed.slice(0, 32);
  renderMarkersList();
  drawAllCharts();
  showToast(`书签已重命名为「${mk.label}」`, 'ok');
  return true;
}

function renderMarkersList() {
  const sec = $('markersSection');
  const list = $('markerList');
  if (!sec || !list || !app.waveform) return;
  updateToolbarMenuBadges();
  sec.style.display = app.markers.length > 0 ? 'block' : 'none';
  list.innerHTML = '';
  const dt = app.waveform.sampleInterval;
  app.markers.forEach((mk) => {
    const row = document.createElement('div');
    row.className = 'marker-item';
    row.title = '单击跳转，双击重命名';

    const main = document.createElement('div');
    main.className = 'marker-main';

    const lblEl = document.createElement('strong');
    lblEl.className = 'marker-label';
    lblEl.textContent = mk.label;

    const timeEl = document.createElement('span');
    timeEl.className = 'marker-time';
    timeEl.textContent = `@ ${formatTime(mk.idx * dt)}`;

    main.appendChild(lblEl);
    main.appendChild(timeEl);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'marker-del';
    delBtn.title = '删除';
    delBtn.innerHTML = '&times;';

    row.appendChild(main);
    row.appendChild(delBtn);

    row.addEventListener('click', (e) => {
      if (e.target.closest('.marker-del') || e.target.closest('.marker-rename-input')) return;
      jumpToSampleIndex(mk.idx);
    });

    row.addEventListener('dblclick', (e) => {
      if (e.target.closest('.marker-del') || e.target.closest('.marker-rename-input')) return;
      e.stopPropagation();
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'marker-rename-input';
      input.value = mk.label;
      input.maxLength = 32;
      lblEl.replaceWith(input);
      input.focus();
      input.select();

      let finished = false;
      const finish = (save) => {
        if (finished) return;
        finished = true;
        if (save) {
          const next = input.value.trim();
          if (next && next !== mk.label) {
            mk.label = next;
            showToast(`已重命名书签为「${next}」`, 'ok');
          }
        }
        renderMarkersList();
        drawAllCharts();
      };

      input.addEventListener('click', (ev) => ev.stopPropagation());
      input.addEventListener('keydown', (ev) => {
        ev.stopPropagation();
        if (ev.key === 'Enter') {
          ev.preventDefault();
          finish(true);
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          finish(false);
        }
      });
      input.addEventListener('blur', () => finish(true));
    });

    delBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      deleteMarkerById(mk.id);
    });
    list.appendChild(row);
  });
}

// ============================================================
// CHANNEL CONFIG, MATH, RAW & EXPORT MODALS
// ============================================================

function openChCfgModal(idx) {
  const wf = app.waveform;
  if (!wf || !wf.channels[idx]) return;
  app.editingChannelIdx = idx;
  const ch = wf.channels[idx];
  $('chCfgTitle').textContent = `通道设置 · ${ch.name}`;
  $('chCfgName').value = ch.name;
  $('chCfgUnit').value = ch.unit || '';
  $('chCfgScale').value = ch.scale;
  $('chCfgOffset').value = ch.offset;
  $('chCfgModal').style.display = 'grid';
}
function closeChCfgModal() { $('chCfgModal').style.display = 'none'; app.editingChannelIdx = -1; }
function saveChCfg() {
  const wf = app.waveform;
  const ch = wf && wf.channels[app.editingChannelIdx];
  if (!ch) return;
  const name = ($('chCfgName').value || '').trim();
  const unit = ($('chCfgUnit').value || '').trim();
  const scale = parseFloat($('chCfgScale').value);
  const offset = parseFloat($('chCfgOffset').value);
  if (name) ch.name = name;
  ch.unit = unit;
  ch.scale = (Number.isFinite(scale) && scale !== 0) ? scale : 1;
  ch.offset = Number.isFinite(offset) ? offset : 0;
  for (const chart of app.charts) chart.invalidateCache();
  rebuildChartsAndLegend();
  populateSidebar(wf);
  drawAllCharts();
  closeChCfgModal();
  showToast(`已更新 ${ch.name} 设置`, 'ok');
}

function openMathModal() {
  const wf = app.waveform;
  if (!wf || wf.channels.length === 0) return;
  const selA = $('mathChA'), selB = $('mathChB');
  selA.innerHTML = ''; selB.innerHTML = '';
  wf.channels.forEach((ch, idx) => {
    const o1 = document.createElement('option');
    o1.value = String(idx);
    o1.textContent = `${ch.name} (${ch.unit || '-'})`;
    selA.appendChild(o1);
    const o2 = o1.cloneNode(true);
    if (idx === Math.min(1, wf.channels.length - 1)) o2.selected = true;
    selB.appendChild(o2);
  });
  $('mathName').value = ''; $('mathUnit').value = '';
  updateMathOpVisibility();
  $('mathModal').style.display = 'grid';
}
function closeMathModal() { $('mathModal').style.display = 'none'; }
function updateMathOpVisibility() {
  const op = $('mathOp').value;
  $('mathChBWrap').style.display = (MATH_OPS[op] && MATH_OPS[op].binary) ? 'block' : 'none';
}
function confirmCreateMathChannel() {
  const wf = app.waveform;
  if (!wf) return;
  try {
    const newCh = createMathChannel(wf, {
      op: $('mathOp').value,
      chAIdx: parseInt($('mathChA').value, 10),
      chBIdx: parseInt($('mathChB').value, 10),
      name: $('mathName').value,
      unit: $('mathUnit').value,
    });
    wf.channels.push(newCh);
    wf.nWaveforms = wf.channels.length;
    rebuildChartsAndLegend();
    populateSidebar(wf);
    drawAllCharts();
    updateFooterInfo();
    closeMathModal();
    showToast(`已创建数学通道 ${newCh.name}`, 'ok');
  } catch (err) {
    showToast(err.message || '数学通道创建失败', 'err');
  }
}

function openRawModal(buffer, fileName, append) {
  app.pendingRaw = { buffer, fileName, append };
  $('rawFileInfo').textContent = `文件：${fileName}（${formatBytes(buffer.byteLength)}），请设置二进制解析参数：`;
  const hexBox = $('rawHexBox');
  const copyBtn = $('btnCopyRawDiag');
  if (hexBox && typeof formatHexPreview === 'function') {
    hexBox.textContent = formatHexPreview(buffer, 64);
    hexBox.style.display = 'block';
  }
  if (copyBtn) copyBtn.style.display = 'inline-flex';
  $('rawModal').style.display = 'grid';
}
function closeRawModal() { $('rawModal').style.display = 'none'; app.pendingRaw = null; }
function confirmRawImport() {
  if (!app.pendingRaw) return;
  const { buffer, fileName, append } = app.pendingRaw;
  try {
    const parsed = parseRawBinary(buffer, {
      dtype: $('rawDtype').value, endian: $('rawEndian').value, layout: $('rawLayout').value,
      channels: parseInt($('rawChannels').value, 10) || 1, sampleRate: parseFloat($('rawSampleRate').value) || 1e6,
      headerBytes: parseInt($('rawHeaderBytes').value, 10) || 0, scale: parseFloat($('rawScale').value) || 1,
      offset: parseFloat($('rawOffset').value) || 0, unit: $('rawUnit').value || 'V',
    });
    closeRawModal();
    applyParsedWaveform(parsed, buffer, fileName, append);
  } catch (err) {
    showToast(err.message || '原始二进制解析失败', 'err');
  }
}

function getVisibleSampleRange() {
  const wf = app.waveform;
  if (!wf) return { startIdx: 0, endIdx: 0 };
  const z = getCurrentGlobalZoom({ tStart: 0, tEnd: wf.nSamples });
  return { startIdx: Math.max(0, Math.floor(z.tStart)), endIdx: Math.min(wf.nSamples, Math.ceil(z.tEnd)) };
}
function getCursorSampleRange() {
  const wf = app.waveform;
  if (!wf || !app.cursors.enabled) return null;
  const a = Math.min(app.cursors.t1Idx, app.cursors.t2Idx);
  const b = Math.max(app.cursors.t1Idx, app.cursors.t2Idx);
  return { startIdx: Math.max(0, Math.floor(a)), endIdx: Math.min(wf.nSamples, Math.ceil(b) + 1) };
}
function cropFormatExt(fmt) {
  return fmt === 'ksbin' ? 'bin' : fmt;
}
function suggestCropFilename(origName, fmt) {
  const ext = cropFormatExt(fmt);
  return `${(origName || 'waveform').replace(/\.[^.]+$/, '')}_crop.${ext}`;
}
function setCropFormat(fmt) {
  app.cropFormat = fmt;
  ['bin', 'ksbin', 'csv', 'json', 'png'].forEach(k => {
    const id = 'cropFmt' + k[0].toUpperCase() + k.slice(1);
    $(id).classList.toggle('active', fmt === k);
  });
  const isPng = fmt === 'png';
  const ext = cropFormatExt(fmt);
  $('cropRangeSection').style.display = isPng ? 'none' : 'block';
  $('cropSummaryBox').style.display = isPng ? 'none' : 'grid';
  if ($('cropPngReportWrap')) $('cropPngReportWrap').style.display = isPng ? 'inline-flex' : 'none';
  $('btnCropConfirmText').textContent = `另存为 .${ext}`;
  const curName = ($('cropFilename').value || '').trim();
  $('cropFilename').value = curName ? curName.replace(/\.(bin|csv|json|png)$/i, '') + '.' + ext : suggestCropFilename(app.fileName, fmt);
  updateCropPreview();
}
function getSelectedCropChannelIndices() {
  return Array.from(document.querySelectorAll('#cropChannels input[type="checkbox"]:checked')).map(el => parseInt(el.value, 10));
}
function updateCropPreview() {
  const wf = app.waveform;
  if (!wf) return;
  if (app.cropFormat === 'png') { $('cropError').style.display = 'none'; $('btnCropConfirm').disabled = false; return; }
  const startIdx = parseInt($('cropStartIdx').value, 10);
  const endIdx = parseInt($('cropEndIdx').value, 10);
  const chIndices = getSelectedCropChannelIndices();
  const dt = wf.sampleInterval;
  const validStart = Number.isFinite(startIdx) ? Math.max(0, Math.min(wf.nSamples - 1, startIdx)) : 0;
  const validEnd = Number.isFinite(endIdx) ? Math.max(0, Math.min(wf.nSamples, endIdx)) : 0;
  const nPts = Math.max(0, validEnd - validStart);

  $('cropStartTime').textContent = 't = ' + formatTime(validStart * dt);
  $('cropEndTime').textContent = 't = ' + formatTime(validEnd * dt);
  $('cropSumPoints').textContent = nPts.toLocaleString();
  $('cropSumDuration').textContent = formatTime(nPts * dt);
  $('cropSumChannels').textContent = `${chIndices.length} / ${wf.channels.length}`;

  const fmt = app.cropFormat;
  const isLosslessBin = canLosslessRigolBinCrop(app.rawBuffer, wf, chIndices);
  $('cropFmtBinSub').textContent = isLosslessBin ? '原格式无损裁剪' : '转为标准 RIGOL .bin';

  const minPts = fmt === 'bin' ? MIN_CROP_POINTS : 2;
  const binFileHdr = isLosslessBin ? (wf.fileHdrSize || FILE_HDR_SIZE) : FILE_HDR_SIZE;
  const binChHdr = isLosslessBin ? (wf.chHdrSize || CH_HDR_SIZE) : CH_HDR_SIZE;
  const isExactSize = fmt === 'bin' || fmt === 'ksbin';
  const estSize = fmt === 'bin'
    ? binFileHdr + chIndices.length * (binChHdr + nPts * 4)
    : (fmt === 'ksbin'
      ? KEYSIGHT_FILE_HDR_SIZE + chIndices.length * (KEYSIGHT_WF_HDR_SIZE + KEYSIGHT_BUF_HDR_SIZE + nPts * 4)
      : (fmt === 'csv' ? nPts * (14 + chIndices.length * 11) : 512 + nPts * chIndices.length * 9));
  $('cropSumSize').textContent = chIndices.length > 0 && nPts > 0 ? (isExactSize ? '' : '~') + formatBytes(estSize) : '-';

  let errMsg = '';
  if (!Number.isFinite(startIdx) || !Number.isFinite(endIdx) || startIdx < 0 || endIdx > wf.nSamples) errMsg = `采样点范围必须在 0 ~ ${wf.nSamples.toLocaleString()} 之间`;
  else if (nPts < minPts) errMsg = `该格式导出至少需要 ${minPts} 个采样点（当前 ${nPts} 点）`;
  else if (chIndices.length === 0) errMsg = '请至少选择一个通道';
  else if (fmt === 'bin' && chIndices.length > MAX_RIGOL_BIN_CHANNELS) errMsg = `RIGOL .bin 最多支持导出 ${MAX_RIGOL_BIN_CHANNELS} 个通道（当前 ${chIndices.length} 个）`;
  else if (fmt === 'ksbin' && chIndices.length > MAX_KEYSIGHT_BIN_CHANNELS) errMsg = `Keysight .bin 最多支持导出 ${MAX_KEYSIGHT_BIN_CHANNELS} 个通道（当前 ${chIndices.length} 个）`;

  $('cropError').textContent = errMsg;
  $('cropError').style.display = errMsg ? 'block' : 'none';
  $('btnCropConfirm').disabled = Boolean(errMsg);
}
function applyCropPreset(mode) {
  const curRange = getCursorSampleRange();
  const viewRange = getVisibleSampleRange();
  const useCur = mode === 'cursors' && curRange;
  const range = useCur ? curRange : viewRange;
  $('cropPresetCursors').classList.toggle('active', Boolean(useCur));
  $('cropPresetView').classList.toggle('active', !useCur);
  $('cropStartIdx').value = range.startIdx;
  $('cropEndIdx').value = range.endIdx;
  updateCropPreview();
}
function openCropModal() {
  const wf = app.waveform;
  if (!wf) { showToast('请先打开一个波形文件', 'err'); return; }
  const canLossless = canLosslessRigolBinCrop(app.rawBuffer, wf);
  $('cropFmtBin').disabled = false;
  $('cropFmtBinSub').textContent = canLossless ? '原格式无损裁剪' : '转为标准 RIGOL .bin';

  const curRange = getCursorSampleRange();
  const viewRange = getVisibleSampleRange();
  const dt = wf.sampleInterval;
  $('cropPresetCursors').disabled = !curRange;
  $('cropPresetCursorsSub').textContent = curRange ? `${(curRange.endIdx - curRange.startIdx).toLocaleString()} 点 · ${formatTime((curRange.endIdx - curRange.startIdx) * dt)}` : '未启用光标';
  $('cropPresetViewSub').textContent = `${(viewRange.endIdx - viewRange.startIdx).toLocaleString()} 点 · ${formatTime((viewRange.endIdx - viewRange.startIdx) * dt)}`;
  $('cropStartIdx').max = Math.max(0, wf.nSamples - 2);
  $('cropEndIdx').max = wf.nSamples;

  const chBox = $('cropChannels');
  chBox.innerHTML = '';
  const anyEnabled = wf.channels.some(c => c.enabled);
  wf.channels.forEach((ch, idx) => {
    const checked = anyEnabled ? ch.enabled : true;
    const label = document.createElement('label');
    label.className = 'crop-ch-chip' + (checked ? ' selected' : '');
    label.innerHTML = `<input type="checkbox" value="${idx}" ${checked ? 'checked' : ''}><span class="swatch" style="background:${getChColor(ch.chNumber)}"></span><span>${ch.name}</span>`;
    const input = label.querySelector('input');
    input.addEventListener('change', () => { label.classList.toggle('selected', input.checked); updateCropPreview(); });
    chBox.appendChild(label);
  });

  $('cropFilename').value = suggestCropFilename(app.fileName, app.cropFormat);
  setCropFormat(app.cropFormat);
  applyCropPreset(curRange ? 'cursors' : 'view');
  $('cropModal').style.display = 'grid';
}
function closeCropModal() { $('cropModal').style.display = 'none'; }
async function saveCroppedOutput() {
  const wf = app.waveform;
  if (!wf) return;
  const fmt = app.cropFormat;
  const ext = '.' + cropFormatExt(fmt);
  const startIdx = parseInt($('cropStartIdx').value, 10);
  const endIdx = parseInt($('cropEndIdx').value, 10);
  const channelIndices = getSelectedCropChannelIndices();
  let outName = ($('cropFilename').value || '').trim() || suggestCropFilename(app.fileName, fmt);
  if (!outName.toLowerCase().endsWith(ext)) outName += ext;

  try {
    let blob, byteLen;
    if (fmt === 'png') {
      const canvases = app.charts.filter(c => c.isOverlay || (c.channel && c.channel.enabled)).map(c => c.canvas);
      if (app.fftVisible && $('fftCanvas')) canvases.push($('fftCanvas'));
      if (app.xyVisible && $('xyCanvas')) canvases.push($('xyCanvas'));
      let reportMeta = null;
      if ($('cropPngReport') && $('cropPngReport').checked) {
        const z = getCurrentGlobalZoom({ tStart: 0, tEnd: wf.nSamples });
        const i0 = Math.max(0, Math.floor(z.tStart));
        const i1 = Math.min(wf.nSamples, Math.ceil(z.tEnd));
        const rows = wf.channels.filter(c => c.enabled).map(ch => {
          const m = computeWindowMeasurements(ch, i0, i1);
          const u = ch.unit || 'V';
          return {
            name: ch.name,
            color: ch.isRef ? '#8b5cf6' : getChColor(ch.chNumber),
            vpp: m ? `${m.vpp.toPrecision(4)} ${u}` : '-',
            rms: m ? `${m.rms.toPrecision(4)} ${u}` : '-',
            min: m ? `${m.min.toPrecision(4)} ${u}` : '-',
            max: m ? `${m.max.toPrecision(4)} ${u}` : '-',
            freq: (m && Number.isFinite(m.freq)) ? formatFreq(m.freq) : '-',
            duty: (m && Number.isFinite(m.duty)) ? `${m.duty.toFixed(1)}%` : '-',
          };
        });
        let cursorSummary = '';
        if (app.cursors.enabled) {
          const dtSec = Math.abs(app.cursors.t2Idx - app.cursors.t1Idx) * wf.sampleInterval;
          const inv = dtSec > 0 ? formatFreq(1 / dtSec) : '-';
          cursorSummary = `Cursors: T1=${formatTime(app.cursors.t1Idx * wf.sampleInterval)}  T2=${formatTime(app.cursors.t2Idx * wf.sampleInterval)}  Δt=${formatTime(dtSec)}  (1/Δt=${inv})`;
        }
        reportMeta = {
          dark: isDarkTheme(),
          subTitle: `${wf.format ? wf.format.name : ''} · ${wf.model || ''} · ${formatSampleRate(wf.sampleRate)} · ${wf.nSamples.toLocaleString()} pts`,
          cursorSummary,
          rows,
        };
      }
      blob = await compositeChartsToPngBlob(canvases, `${app.fileName} — ${$('timeReadout').textContent}`, reportMeta);
      byteLen = blob.size;
    } else if (fmt === 'csv') {
      blob = new Blob([buildCroppedCsv(wf, { startIdx, endIdx, channelIndices })], { type: 'text/csv;charset=utf-8' });
      byteLen = blob.size;
    } else if (fmt === 'json') {
      blob = new Blob([buildCroppedJson(wf, { startIdx, endIdx, channelIndices, markers: app.markers })], { type: 'application/json;charset=utf-8' });
      byteLen = blob.size;
    } else if (fmt === 'ksbin') {
      const outBuf = buildKeysightBin(wf, { startIdx, endIdx, channelIndices });
      blob = new Blob([outBuf], { type: 'application/octet-stream' });
      byteLen = outBuf.byteLength;
    } else {
      const outBuf = buildCroppedRigolBin(app.rawBuffer, wf, { startIdx, endIdx, channelIndices });
      blob = new Blob([outBuf], { type: 'application/octet-stream' });
      byteLen = outBuf.byteLength;
    }

    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = outName;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    closeCropModal();
    showToast(`已导出 ${outName}（${formatBytes(byteLen)}）`, 'ok');
  } catch (err) {
    showToast(err.message || '导出失败', 'err');
  }
}

function reparseWithOutlierLimit(val) {
  app.outlierMaxAbsVolt = Number(val);
  if (!app.rawBuffer || !app.waveform || !app.waveform.supportsOutlierFilter) return;
  const prevZoom = { ...getCurrentGlobalZoom() };
  try {
    const wf = parseRigolBin(app.rawBuffer, { maxAbsVolt: app.outlierMaxAbsVolt });
    app.waveform = wf;
    rebuildChartsAndLegend();
    populateSidebar(wf);
    syncGlobalZoom(Math.max(0, Math.min(wf.nSamples - 1, prevZoom.tStart)), Math.max(1, Math.min(wf.nSamples, prevZoom.tEnd)));
    showToast(app.outlierMaxAbsVolt > 0 ? `异常值阈值已设为 ±${app.outlierMaxAbsVolt} V` : '已关闭异常值过滤（高压模式）', 'ok');
  } catch (err) {
    showToast(err.message || '重新解析失败', 'err');
  }
}

// ============================================================
// EVENT WIRING
// ============================================================

$('btnOpen').addEventListener('click', () => $('fileInput').click());
$('btnOpen2').addEventListener('click', () => $('fileInput').click());
$('btnLoadDemo').addEventListener('click', loadDemoWaveform);
if ($('btnLoadDemoMenu')) $('btnLoadDemoMenu').addEventListener('click', loadDemoWaveform);
$('btnAppendFile').addEventListener('click', () => $('appendFileInput').click());
$('btnTheme').addEventListener('click', toggleTheme);

$('fileInput').addEventListener('change', (e) => { if (e.target.files[0]) loadFile(e.target.files[0], { append: false }); e.target.value = ''; });
$('appendFileInput').addEventListener('change', (e) => { if (e.target.files[0]) loadFile(e.target.files[0], { append: true }); e.target.value = ''; });

let dragCounter = 0;
window.addEventListener('dragenter', (e) => { e.preventDefault(); dragCounter++; if (app.waveform) $('dropOverlay').style.display = 'grid'; else $('dropZone').classList.add('drag-over'); });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('dragleave', (e) => { e.preventDefault(); dragCounter = Math.max(0, dragCounter - 1); if (dragCounter === 0) { $('dropOverlay').style.display = 'none'; $('dropZone').classList.remove('drag-over'); } });
window.addEventListener('drop', (e) => {
  e.preventDefault(); dragCounter = 0; $('dropOverlay').style.display = 'none'; $('dropZone').classList.remove('drag-over');
  const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (!file) return;
  if (app.waveform) { app.pendingDropFile = file; $('dropActionFileName').textContent = file.name; $('dropActionModal').style.display = 'grid'; }
  else loadFile(file, { append: false });
});

$('btnDropActionClose').addEventListener('click', () => { $('dropActionModal').style.display = 'none'; app.pendingDropFile = null; });
$('btnDropActionReplace').addEventListener('click', () => { const f = app.pendingDropFile; $('dropActionModal').style.display = 'none'; app.pendingDropFile = null; if (f) loadFile(f, { append: false }); });
$('btnDropActionAppend').addEventListener('click', () => { const f = app.pendingDropFile; $('dropActionModal').style.display = 'none'; app.pendingDropFile = null; if (f) loadFile(f, { append: true }); });

// Dropdown menu wiring (视图 / 分析)
document.querySelectorAll('.dropdown-trigger').forEach((btn) => {
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const wrap = btn.closest('.dropdown');
    const willOpen = !wrap.classList.contains('open');
    closeAllDropdowns();
    if (willOpen) {
      wrap.classList.add('open');
      btn.setAttribute('aria-expanded', 'true');
      positionDropdownMenu(wrap);
    }
  });
});
document.querySelectorAll('.dropdown-item').forEach((item) => {
  item.addEventListener('click', () => closeAllDropdowns());
});
document.addEventListener('click', (e) => {
  if (!e.target.closest('.dropdown')) closeAllDropdowns();
});

$('btnFullZoom').addEventListener('click', setFullZoom);
if ($('btnModePan')) $('btnModePan').addEventListener('click', () => setInteractMode('pan'));
if ($('btnModeCursor')) $('btnModeCursor').addEventListener('click', () => setInteractMode('cursor'));
if ($('btnModeMarker')) $('btnModeMarker').addEventListener('click', () => setInteractMode('marker'));
$('btnLockY').addEventListener('click', toggleYLock);
$('btnOverlay').addEventListener('click', toggleOverlayMode);
$('btnNormalize').addEventListener('click', toggleOverlayNormalize);
$('btnTimeMode').addEventListener('click', toggleTimeAxisMode);
$('btnFft').addEventListener('click', toggleFFT);
$('btnMath').addEventListener('click', openMathModal);
$('btnSearch').addEventListener('click', toggleSearchBar);
$('btnDecode').addEventListener('click', toggleDecodeBar);
$('btnMarker').addEventListener('click', addMarkerAtCurrentPos);
$('btnCropSave').addEventListener('click', openCropModal);

function isMobileViewport() {
  return window.innerWidth <= 900;
}

function syncMobileDrawerBackdrop() {
  const mainEl = document.querySelector('main');
  const bd = $('drawerBackdrop');
  if (!mainEl || !bd) return;
  const open = isMobileViewport() && (
    !mainEl.classList.contains('left-collapsed') ||
    !mainEl.classList.contains('right-collapsed')
  );
  bd.classList.toggle('show', open);
}

function closeMobileDrawers() {
  if (!isMobileViewport()) return;
  const mainEl = document.querySelector('main');
  if (!mainEl) return;
  mainEl.classList.add('left-collapsed', 'right-collapsed');
  $('btnToggleLeft').classList.remove('active');
  $('btnToggleRight').classList.remove('active');
  syncMobileDrawerBackdrop();
}

// Default to collapsed sidebars on narrow/mobile screens so waveform gets full width
(function initMobileLayout() {
  if (isMobileViewport()) {
    const mainEl = document.querySelector('main');
    if (mainEl) mainEl.classList.add('left-collapsed', 'right-collapsed');
  }
})();

// Resizable left & right sidebar splitters (desktop) with localStorage persistence
(function initSidebarSplitters() {
  const mainEl = document.querySelector('main');
  const leftSp = $('leftSplitter');
  const rightSp = $('rightSplitter');
  if (!mainEl || !leftSp || !rightSp) return;

  const DEF_LEFT = 270;
  const DEF_RIGHT = 370;

  try {
    const savedL = parseInt(localStorage.getItem('wv_left_w'), 10);
    const savedR = parseInt(localStorage.getItem('wv_right_w'), 10);
    if (savedL >= 180 && savedL <= 560) mainEl.style.setProperty('--left-w', savedL + 'px');
    if (savedR >= 240 && savedR <= 720) mainEl.style.setProperty('--right-w', savedR + 'px');
  } catch (_) {}

  function bindSplitter(el, side) {
    let dragging = false;
    let startX = 0;
    let startW = 0;

    el.addEventListener('pointerdown', (e) => {
      if (isMobileViewport() || e.button !== 0) return;
      dragging = true;
      startX = e.clientX;
      const curStr = getComputedStyle(mainEl).getPropertyValue(side === 'left' ? '--left-w' : '--right-w');
      startW = parseFloat(curStr) || (side === 'left' ? DEF_LEFT : DEF_RIGHT);
      mainEl.classList.add('resizing');
      el.classList.add('dragging');
      document.body.style.cursor = 'col-resize';
      try { el.setPointerCapture(e.pointerId); } catch (_) {}
      e.preventDefault();
    });

    el.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const vw = window.innerWidth || 1280;
      let nextW;
      if (side === 'left') {
        nextW = Math.max(180, Math.min(Math.min(540, Math.round(vw * 0.45)), Math.round(startW + dx)));
        mainEl.style.setProperty('--left-w', nextW + 'px');
      } else {
        nextW = Math.max(240, Math.min(Math.min(720, Math.round(vw * 0.58)), Math.round(startW - dx)));
        mainEl.style.setProperty('--right-w', nextW + 'px');
      }
      resizeChartsSoon();
    });

    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      mainEl.classList.remove('resizing');
      el.classList.remove('dragging');
      document.body.style.cursor = '';
      try {
        const val = parseInt(mainEl.style.getPropertyValue(side === 'left' ? '--left-w' : '--right-w'), 10);
        if (val > 0) localStorage.setItem(side === 'left' ? 'wv_left_w' : 'wv_right_w', String(val));
      } catch (_) {}
      resizeChartsSoon();
    };
    el.addEventListener('pointerup', endDrag);
    el.addEventListener('pointercancel', endDrag);

    el.addEventListener('dblclick', () => {
      const defW = side === 'left' ? DEF_LEFT : DEF_RIGHT;
      mainEl.style.setProperty(side === 'left' ? '--left-w' : '--right-w', defW + 'px');
      try { localStorage.removeItem(side === 'left' ? 'wv_left_w' : 'wv_right_w'); } catch (_) {}
      resizeChartsSoon();
    });
  }

  bindSplitter(leftSp, 'left');
  bindSplitter(rightSp, 'right');
})();

$('btnToggleLeft').addEventListener('click', () => {
  const mainEl = document.querySelector('main');
  const opening = mainEl.classList.contains('left-collapsed');
  mainEl.classList.toggle('left-collapsed');
  $('btnToggleLeft').classList.toggle('active', opening);
  if (isMobileViewport() && opening) {
    mainEl.classList.add('right-collapsed');
    $('btnToggleRight').classList.remove('active');
  }
  syncMobileDrawerBackdrop();
  resizeChartsSoon();
});
$('btnToggleRight').addEventListener('click', () => {
  const mainEl = document.querySelector('main');
  const opening = mainEl.classList.contains('right-collapsed');
  mainEl.classList.toggle('right-collapsed');
  $('btnToggleRight').classList.toggle('active', opening);
  if (isMobileViewport() && opening) {
    mainEl.classList.add('left-collapsed');
    $('btnToggleLeft').classList.remove('active');
  }
  syncMobileDrawerBackdrop();
  resizeChartsSoon();
});
if ($('drawerBackdrop')) $('drawerBackdrop').addEventListener('click', closeMobileDrawers);
if ($('btnCloseLeftDrawer')) $('btnCloseLeftDrawer').addEventListener('click', closeMobileDrawers);
if ($('btnCloseRightDrawer')) $('btnCloseRightDrawer').addEventListener('click', closeMobileDrawers);

// Right panel stats tabs (Amplitude/RMS vs Timing/Edges)
$('tabAmpStats').addEventListener('click', () => {
  $('tabAmpStats').classList.add('active'); $('tabTimingStats').classList.remove('active');
  $('statsTable').style.display = 'table'; $('timingTable').style.display = 'none';
});
$('tabTimingStats').addEventListener('click', () => {
  $('tabTimingStats').classList.add('active'); $('tabAmpStats').classList.remove('active');
  $('timingTable').style.display = 'table'; $('statsTable').style.display = 'none';
});

// Search controls
$('searchChSelect').addEventListener('change', () => {
  const ch = app.waveform && app.waveform.channels[parseInt($('searchChSelect').value, 10) || 0];
  if (ch) $('searchThreshold').value = ((ch.min + ch.max) * 0.5).toPrecision(4);
});
$('btnRunSearch').addEventListener('click', runEventSearch);
$('btnSearchPrev').addEventListener('click', () => stepSearchMatch(-1));
$('btnSearchNext').addEventListener('click', () => stepSearchMatch(1));
$('btnSearchClear').addEventListener('click', () => { app.search.matches = []; app.search.currentIdx = -1; $('searchCount').textContent = '0 处'; drawAllCharts(); });

// Right aside top-level tabs (测量 / 解码器)
$('tabAsideMeasure').addEventListener('click', () => switchRightAsideTab('measure'));
$('tabAsideDecode').addEventListener('click', () => switchRightAsideTab('decode'));

// Decode controls (right sidebar DSView-style decoder panel)
$('btnAddDecoder').addEventListener('click', () => openDecoderConfig(null));
$('btnCancelDecoder').addEventListener('click', () => { app.editingDecoderId = null; $('decConfigBox').style.display = 'none'; });
$('btnClearDecoders').addEventListener('click', () => {
  app.decoders = [];
  app.decodeSelected = null;
  $('decConfigBox').style.display = 'none';
  renderDecoderPanel();
  drawAllCharts();
});
$('decFilterInput').addEventListener('input', renderDecoderPanel);
$('decodeProto').addEventListener('change', syncDecodeProtoFields);
$('btnRunDecode').addEventListener('click', runProtocolDecode);
$('btnExportDecodeCsv').addEventListener('click', exportDecodedCsv);
$('btnLocateDecodeFrame').addEventListener('click', locateSelectedDecodeFrame);
$('decSearchInput').addEventListener('input', () => { app.decodeSearchCur = -1; renderDecodedResultsTable(); });
if ($('decErrorsOnly')) $('decErrorsOnly').addEventListener('change', () => { app.decodeSearchCur = -1; renderDecodedResultsTable(); });
$('decSearchInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); stepDecodeSearch(e.shiftKey ? -1 : 1); }
});
$('btnDecSearchPrev').addEventListener('click', () => stepDecodeSearch(-1));
$('btnDecSearchNext').addEventListener('click', () => stepDecodeSearch(1));

// Cursors, outlier, FFT
$('btnToggleCursors').addEventListener('click', () => {
  if (!app.waveform) return;
  app.cursors.enabled = !app.cursors.enabled;
  const btn = $('btnToggleCursors');
  btn.classList.toggle('active', app.cursors.enabled);
  btn.textContent = app.cursors.enabled ? '关闭光标' : '启用光标';
  $('cursorReadout').style.display = app.cursors.enabled ? 'block' : 'none';
  if (app.cursors.enabled) { initCursorsForNewWaveform(true); updateCursorReadout(); }
  drawAllCharts();
});
$('outlierLimit').addEventListener('change', (e) => reparseWithOutlierLimit(e.target.value));
$('fftChSelect').addEventListener('change', (e) => { app.fftChannelIdx = parseInt(e.target.value, 10) || 0; drawFFTIfVisible(); });
$('fftWinSelect').addEventListener('change', drawFFTIfVisible);
$('fftScaleSelect').addEventListener('change', drawFFTIfVisible);

// Export, channel config, math, raw modals
$('btnCropClose').addEventListener('click', closeCropModal);
$('btnCropCancel').addEventListener('click', closeCropModal);
$('btnCropConfirm').addEventListener('click', saveCroppedOutput);
$('cropFmtBin').addEventListener('click', () => setCropFormat('bin'));
$('cropFmtKsbin').addEventListener('click', () => setCropFormat('ksbin'));
$('cropFmtCsv').addEventListener('click', () => setCropFormat('csv'));
$('cropFmtJson').addEventListener('click', () => setCropFormat('json'));
$('cropFmtPng').addEventListener('click', () => setCropFormat('png'));
$('cropPresetCursors').addEventListener('click', () => applyCropPreset('cursors'));
$('cropPresetView').addEventListener('click', () => applyCropPreset('view'));
$('cropStartIdx').addEventListener('input', updateCropPreview);
$('cropEndIdx').addEventListener('input', updateCropPreview);
$('cropSelectAllCh').addEventListener('click', () => {
  document.querySelectorAll('#cropChannels input[type="checkbox"]').forEach(el => { el.checked = true; el.closest('.crop-ch-chip').classList.add('selected'); });
  updateCropPreview();
});

$('btnChCfgClose').addEventListener('click', closeChCfgModal);
$('btnChCfgSave').addEventListener('click', saveChCfg);
$('btnChCfgReset').addEventListener('click', () => { $('chCfgScale').value = '1'; $('chCfgOffset').value = '0'; });
document.querySelectorAll('.probe-chip').forEach(btn => btn.addEventListener('click', () => { $('chCfgScale').value = btn.dataset.scale; }));

$('btnMathClose').addEventListener('click', closeMathModal);
$('btnMathCancel').addEventListener('click', closeMathModal);
$('btnMathConfirm').addEventListener('click', confirmCreateMathChannel);
$('mathOp').addEventListener('change', updateMathOpVisibility);

$('btnRawClose').addEventListener('click', closeRawModal);
$('btnRawCancel').addEventListener('click', closeRawModal);
$('btnRawConfirm').addEventListener('click', confirmRawImport);

window.addEventListener('keydown', (e) => {
  const tag = (e.target && e.target.tagName || '').toLowerCase();
  const inInput = tag === 'input' || tag === 'textarea' || tag === 'select';
  if (e.key === 'Escape') {
    closeAllDropdowns();
    closeCropModal(); closeChCfgModal(); closeMathModal(); closeRawModal();
    if ($('shortcutsModal')) $('shortcutsModal').style.display = 'none';
    $('dropActionModal').style.display = 'none';
    if (app.waveform && app.interactMode !== 'pan') setInteractMode('pan');
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    if (app.waveform) { e.preventDefault(); openCropModal(); }
    return;
  }
  if (inInput) return;
  if (e.key === '?') {
    if ($('shortcutsModal')) $('shortcutsModal').style.display = 'grid';
    return;
  }
  const k = e.key.toLowerCase();
  if (k === 'd') { toggleTheme(); return; }
  if (!app.waveform) return;
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault();
    const n = app.waveform.nSamples;
    const z = getCurrentGlobalZoom({ tStart: 0, tEnd: n });
    const span = z.tEnd - z.tStart;
    if (span >= n) return;
    const step = span * (e.shiftKey ? 0.5 : 0.15) * (e.key === 'ArrowLeft' ? -1 : 1);
    const newStart = Math.max(0, Math.min(n - span, z.tStart + step));
    syncGlobalZoom(newStart, Math.min(n, newStart + span));
    return;
  }
  if (e.key === '+' || e.key === '=' || e.key === '-' || e.key === '_') {
    e.preventDefault();
    const n = app.waveform.nSamples;
    const z = getCurrentGlobalZoom({ tStart: 0, tEnd: n });
    const curSpan = z.tEnd - z.tStart;
    const factor = (e.key === '-' || e.key === '_') ? 1.5 : (1 / 1.5);
    const newSpan = Math.max(16, Math.min(n, curSpan * factor));
    const mid = (z.tStart + z.tEnd) * 0.5;
    let newStart = mid - newSpan * 0.5;
    let newEnd = newStart + newSpan;
    if (newStart < 0) { newStart = 0; newEnd = Math.min(n, newSpan); }
    else if (newEnd > n) { newEnd = n; newStart = Math.max(0, n - newSpan); }
    syncGlobalZoom(newStart, newEnd);
    return;
  }
  if (k === '1') { setInteractMode('pan'); return; }
  if (k === '2') { setInteractMode('cursor'); return; }
  if (k === '3') { setInteractMode('marker'); return; }
  if (k === 'f') setFullZoom();
  else if (k === 'c') $('btnToggleCursors').click();
  else if (k === 'l') toggleYLock();
  else if (k === 'o') toggleOverlayMode();
  else if (k === 'n') toggleOverlayNormalize();
  else if (k === 't') toggleTimeAxisMode();
  else if (k === 's') toggleFFT();
  else if (k === 'm') openMathModal();
  else if (k === '/') { e.preventDefault(); toggleSearchBar(); }
  else if (k === 'p') toggleDecodeBar();
  else if (k === 'x') toggleXyPanel();
  else if (k === 'b') addMarkerAtCurrentPos();
});

// Product-grade listeners: i18n, XY, Ref, Session, Shortcuts, Cancel, Hex Diag, PWA
if ($('btnLang')) $('btnLang').addEventListener('click', toggleLanguage);
if ($('btnShortcuts')) $('btnShortcuts').addEventListener('click', () => { if ($('shortcutsModal')) $('shortcutsModal').style.display = 'grid'; });
if ($('btnShortcutsClose')) $('btnShortcutsClose').addEventListener('click', () => { $('shortcutsModal').style.display = 'none'; });
if ($('btnShortcutsOk')) $('btnShortcutsOk').addEventListener('click', () => { $('shortcutsModal').style.display = 'none'; });
if ($('btnXy')) $('btnXy').addEventListener('click', () => { closeAllDropdowns(); toggleXyPanel(); });
if ($('xyChX')) $('xyChX').addEventListener('change', (e) => { app.xyChX = parseInt(e.target.value, 10) || 0; drawXYIfVisible(); });
if ($('xyChY')) $('xyChY').addEventListener('change', (e) => { app.xyChY = parseInt(e.target.value, 10) || 0; drawXYIfVisible(); });
if ($('btnRefLock')) $('btnRefLock').addEventListener('click', () => { closeAllDropdowns(); lockReferenceTrace(); });
if ($('btnSaveSession')) $('btnSaveSession').addEventListener('click', () => { closeAllDropdowns(); saveSessionFile(); });
if ($('btnLoadSession')) $('btnLoadSession').addEventListener('click', () => { closeAllDropdowns(); $('sessionFileInput').click(); });
if ($('sessionFileInput')) $('sessionFileInput').addEventListener('change', (e) => {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (f) importSessionFromFile(f);
});
if ($('btnCancelLoad')) $('btnCancelLoad').addEventListener('click', () => {
  app.loadSeq++;
  hideLoading();
  setStatus('已取消', 'warn');
  showToast('已取消文件加载', 'ok');
});
if ($('btnCopyRawDiag')) $('btnCopyRawDiag').addEventListener('click', async () => {
  if (!app.pendingRaw) return;
  const { buffer, fileName } = app.pendingRaw;
  const text = [
    `File: ${fileName}`,
    `Size: ${buffer.byteLength} bytes`,
    `Head (64B):`,
    formatHexPreview(buffer, 64),
  ].join('\n');
  try {
    await navigator.clipboard.writeText(text);
    showToast('已复制文件头诊断信息，可直接粘贴到 GitHub Issue', 'ok');
  } catch (_) {
    showToast('复制失败，请手动选中上方 Hex 文本', 'err');
  }
});

// Auto-save workspace session before leaving page
window.addEventListener('beforeunload', () => { autoSaveSessionToStorage(app); });

// Initialize language
if (typeof applyLanguage === 'function') applyLanguage(detectInitialLang());

// Optional PWA registration (strictly HTTPS / localhost; silent no-op on standalone file://)
if (
  typeof navigator !== 'undefined' &&
  'serviceWorker' in navigator &&
  (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')
) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
// PWA OS File Handling API (double-click .bin / .wfm in desktop OS)
if (typeof window !== 'undefined' && 'launchQueue' in window && window.launchQueue && typeof window.launchQueue.setConsumer === 'function') {
  window.launchQueue.setConsumer(async (launchParams) => {
    if (!launchParams || !launchParams.files || launchParams.files.length === 0) return;
    try {
      const file = await launchParams.files[0].getFile();
      if (file) loadFile(file);
    } catch (_) {}
  });
}

window.addEventListener('resize', () => {
  syncMobileDrawerBackdrop();
  resizeChartsSoon();
});

if (typeof ResizeObserver !== 'undefined') {
  const layoutRO = new ResizeObserver(() => resizeChartsSoon());
  const chartsEl = $('chartsContainer');
  if (chartsEl) layoutRO.observe(chartsEl);
  const fftEl = $('fftPanel');
  if (fftEl) layoutRO.observe(fftEl);
  const xyEl = $('xyPanel');
  if (xyEl) layoutRO.observe(xyEl);
}
const _mainLayoutEl = document.querySelector('main');
if (_mainLayoutEl) {
  _mainLayoutEl.addEventListener('transitionend', (e) => {
    if (e.target === _mainLayoutEl && e.propertyName === 'grid-template-columns') {
      resizeChartsSoon();
    }
  });
}
