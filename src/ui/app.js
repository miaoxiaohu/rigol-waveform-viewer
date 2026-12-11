// ============================================================
// UI / APP CONTROLLER
// ============================================================

let app = {
  waveform: null,
  rawBuffer: null,
  fileName: '',
  charts: [],
  fftChart: null,
  yLocked: false,
  overlayMode: false,
  timeAxisMode: 'relative', // 'relative' | 'absolute'
  fftVisible: false,
  fftChannelIdx: 0,
  cropFormat: 'csv',        // 'bin' | 'csv' | 'json' | 'png'
  outlierMaxAbsVolt: 100,
  globalZoom: { tStart: null, tEnd: null },
  cursors: { enabled: false, t1Idx: 0, t2Idx: 0 },
  pendingRaw: null,         // { buffer, fileName, append }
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
  $('progressFill').style.width = '10%';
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
// FILE LOADING & MULTI-FILE APPEND
// ============================================================

async function loadFile(file, options = {}) {
  if (!file) return;
  const append = Boolean(options.append && app.waveform);

  showLoading(append ? '正在追加对比文件…' : '正在读取文件…', file.name);
  setStatus('读取中', 'warn');

  try {
    const arrayBuffer = await file.arrayBuffer();
    setProgress(0.3);
    await new Promise(r => setTimeout(r, 20));

    showLoading('正在解析波形数据…', '自动识别文件格式');
    setStatus('解析中', 'warn');

    let parsed;
    try {
      parsed = parseWaveformFile(arrayBuffer, file.name, {
        maxAbsVolt: app.outlierMaxAbsVolt,
        forceParser: options.forceParser,
        rawConfig: options.rawConfig,
      });
    } catch (parseErr) {
      if (parseErr && parseErr.code === 'UNKNOWN_FORMAT') {
        hideLoading();
        setStatus('等待参数', 'warn');
        openRawModal(arrayBuffer, file.name, append);
        return;
      }
      throw parseErr;
    }

    setProgress(0.7);
    applyParsedWaveform(parsed, arrayBuffer, file.name, append);
  } catch (err) {
    console.error(err);
    hideLoading();
    setStatus('错误', 'err');
    showToast(err.message || '文件加载失败', 'err');
  }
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
    setTimeout(hideLoading, 180);
    return;
  }

  app.waveform = parsed;
  app.rawBuffer = arrayBuffer;
  app.fileName = fileName;
  app.globalZoom = { tStart: 0, tEnd: parsed.nSamples };
  app.yLocked = false;
  app.fftChannelIdx = 0;
  app.cropFormat = parsed.supportsBinaryCrop ? 'bin' : 'csv';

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
  $('btnLockY').classList.remove('active');
  $('btnFullZoom').classList.add('active');
  $('fileName').textContent = fileName;

  rebuildChartsAndLegend();
  populateSidebar(parsed);
  drawAllCharts();
  updateTimeReadout(0, parsed.nSamples);
  updateFooterInfo();

  setProgress(1.0);
  setStatus('已加载', 'ok');
  showToast(`已加载 ${parsed.format.name} · ${parsed.channels.length} 个通道`, 'ok');
  setTimeout(hideLoading, 180);
}

function updateFooterInfo() {
  const wf = app.waveform;
  if (!wf) {
    $('footerInfo').textContent = '尚未加载波形';
    return;
  }
  $('footerInfo').textContent =
    `${wf.format.name} · ${wf.channels.length} 个通道 · ` +
    `${wf.nSamples.toLocaleString()} 点/通道 · ` +
    `${formatSampleRate(wf.sampleRate)} · ${formatTime(wf.duration)}`;
}

// ============================================================
// CHART BUILDING, LEGEND & SIDEBAR
// ============================================================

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

  // Legend chips with visibility toggle, probe settings gear, and remove button for virtual/appended channels
  const legend = $('chartLegend');
  legend.innerHTML = '';
  wf.channels.forEach((ch, idx) => {
    const item = document.createElement('div');
    item.className = 'legend-item' + (ch.enabled ? ' active' : '');
    const scaleTxt = (ch.scale !== 1 || ch.offset !== 0) ? `×${ch.scale}` : '';
    const unitTxt = ch.unit || '';
    const badge = scaleTxt ? `${scaleTxt} ${unitTxt}`.trim() : unitTxt;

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
      const statsRow = document.querySelector(`#statsTbody tr[data-ch="${ch.chNumber}"]`);
      if (statsRow) statsRow.classList.toggle('dim', !ch.enabled);
      requestAnimationFrame(() => drawAllCharts());
    });

    const cfgBtn = item.querySelector('.ch-cfg-btn');
    cfgBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openChCfgModal(idx);
    });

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

  // Update FFT channel selector
  const fftSel = $('fftChSelect');
  if (fftSel) {
    fftSel.innerHTML = '';
    wf.channels.forEach((ch, idx) => {
      const opt = document.createElement('option');
      opt.value = String(idx);
      opt.textContent = ch.name;
      if (idx === app.fftChannelIdx) opt.selected = true;
      fftSel.appendChild(opt);
    });
  }
}

function populateSidebar(wf) {
  const setVal = (id, text) => {
    const el = $(id);
    if (!el) return;
    el.textContent = text || '-';
    el.classList.toggle('placeholder', !text || text === '-');
  };

  setVal('fmtFormat', wf.format ? `${wf.format.name}` : '-');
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

  // Stats table rows
  const tbody = $('statsTbody');
  tbody.innerHTML = '';
  for (const ch of wf.channels) {
    const tr = document.createElement('tr');
    tr.dataset.ch = ch.chNumber;
    if (!ch.enabled) tr.classList.add('dim');
    tr.innerHTML = `
      <td><span class="swatch" style="background:${getChColor(ch.chNumber)}"></span>${ch.name}</td>
      <td class="s-min">-</td>
      <td class="s-max">-</td>
      <td class="s-p2p">-</td>
      <td class="s-mean">-</td>
      <td class="s-std">-</td>
    `;
    tbody.appendChild(tr);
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

  const refSec = Math.max(Math.abs(t1Sec), Math.abs(t2Sec), tSpan);
  const fmt = makeTimeFormatter(refSec, Math.max(dt, tSpan / 100), 2, true);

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
  const winType = $('fftWinSelect') ? $('fftWinSelect').value : 'hann';
  const yMode = $('fftScaleSelect') ? $('fftScaleSelect').value : 'db';
  const res = app.fftChart.draw(ch, i0, i1, winType, yMode);
  const peakEl = $('fftPeakInfo');
  if (peakEl) {
    peakEl.textContent = res
      ? `峰值: ${formatFreq(res.peakFreq)} (${res.peakDb.toFixed(1)} dB) · N=${res.N}`
      : '峰值: 点数不足';
  }
}

function drawAllCharts() {
  if (!app.waveform) return;
  for (const chart of app.charts) {
    if (chart.isOverlay || (chart.channel && chart.channel.enabled)) {
      chart.draw();
    }
  }
  drawFFTIfVisible();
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

function resizeChartsSoon() {
  requestAnimationFrame(() => {
    for (const chart of app.charts) chart.resize();
    drawFFTIfVisible();
  });
}

// ============================================================
// TOOLBAR TOGGLES (Y-LOCK, OVERLAY, TIME MODE, FFT)
// ============================================================

function toggleYLock() {
  if (!app.waveform) return;
  app.yLocked = !app.yLocked;
  $('btnLockY').classList.toggle('active', app.yLocked);
  for (const chart of app.charts) {
    if (app.yLocked) {
      chart.lockedYRange = chart._lastYRange ? { ...chart._lastYRange } : null;
    } else {
      chart.lockedYRange = null;
    }
  }
  drawAllCharts();
  showToast(app.yLocked ? '已锁定纵轴范围' : '已解锁纵轴自适应', 'ok');
}

function toggleOverlayMode() {
  if (!app.waveform) return;
  app.overlayMode = !app.overlayMode;
  $('btnOverlay').classList.toggle('active', app.overlayMode);
  $('btnOverlay').textContent = app.overlayMode ? '分图' : '叠加';
  rebuildChartsAndLegend();
  drawAllCharts();
  showToast(app.overlayMode ? '已切换为单轴叠加对比模式' : '已切换为多通道堆叠模式', 'ok');
}

function toggleTimeAxisMode() {
  if (!app.waveform) return;
  app.timeAxisMode = app.timeAxisMode === 'relative' ? 'absolute' : 'relative';
  const isAbs = app.timeAxisMode === 'absolute';
  $('btnTimeMode').classList.toggle('active', isAbs);
  $('btnTimeMode').textContent = isAbs ? '绝对时间' : '相对时间';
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
  resizeChartsSoon();
}

// ============================================================
// CHANNEL SETTINGS MODAL (PROBE SCALE / OFFSET / UNIT / NAME)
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

function closeChCfgModal() {
  $('chCfgModal').style.display = 'none';
  app.editingChannelIdx = -1;
}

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

// ============================================================
// MATH CHANNEL MODAL
// ============================================================

function openMathModal() {
  const wf = app.waveform;
  if (!wf || wf.channels.length === 0) return;
  const selA = $('mathChA');
  const selB = $('mathChB');
  selA.innerHTML = '';
  selB.innerHTML = '';
  wf.channels.forEach((ch, idx) => {
    const o1 = document.createElement('option');
    o1.value = String(idx);
    o1.textContent = `${ch.name} (${ch.unit || '-'})`;
    selA.appendChild(o1);
    const o2 = o1.cloneNode(true);
    if (idx === Math.min(1, wf.channels.length - 1)) o2.selected = true;
    selB.appendChild(o2);
  });
  $('mathName').value = '';
  $('mathUnit').value = '';
  updateMathOpVisibility();
  $('mathModal').style.display = 'grid';
}

function closeMathModal() {
  $('mathModal').style.display = 'none';
}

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

// ============================================================
// RAW BINARY IMPORT MODAL
// ============================================================

function openRawModal(buffer, fileName, append) {
  app.pendingRaw = { buffer, fileName, append };
  $('rawFileInfo').textContent = `文件：${fileName}（${formatBytes(buffer.byteLength)}），请设置二进制解析参数：`;
  $('rawModal').style.display = 'grid';
}

function closeRawModal() {
  $('rawModal').style.display = 'none';
  app.pendingRaw = null;
}

function confirmRawImport() {
  if (!app.pendingRaw) return;
  const { buffer, fileName, append } = app.pendingRaw;
  const rawConfig = {
    dtype: $('rawDtype').value,
    endian: $('rawEndian').value,
    layout: $('rawLayout').value,
    channels: parseInt($('rawChannels').value, 10) || 1,
    sampleRate: parseFloat($('rawSampleRate').value) || 1e6,
    headerBytes: parseInt($('rawHeaderBytes').value, 10) || 0,
    scale: parseFloat($('rawScale').value) || 1,
    offset: parseFloat($('rawOffset').value) || 0,
    unit: $('rawUnit').value || 'V',
  };
  try {
    const parsed = parseRawBinary(buffer, rawConfig);
    closeRawModal();
    applyParsedWaveform(parsed, buffer, fileName, append);
  } catch (err) {
    showToast(err.message || '原始二进制解析失败', 'err');
  }
}

// ============================================================
// EXPORT / CROP MODAL (.bin / .csv / .json / .png)
// ============================================================

function getVisibleSampleRange() {
  const wf = app.waveform;
  if (!wf) return { startIdx: 0, endIdx: 0 };
  const z = getCurrentGlobalZoom({ tStart: 0, tEnd: wf.nSamples });
  return {
    startIdx: Math.max(0, Math.floor(z.tStart)),
    endIdx: Math.min(wf.nSamples, Math.ceil(z.tEnd)),
  };
}

function getCursorSampleRange() {
  const wf = app.waveform;
  if (!wf || !app.cursors.enabled) return null;
  const a = Math.min(app.cursors.t1Idx, app.cursors.t2Idx);
  const b = Math.max(app.cursors.t1Idx, app.cursors.t2Idx);
  return {
    startIdx: Math.max(0, Math.floor(a)),
    endIdx: Math.min(wf.nSamples, Math.ceil(b) + 1),
  };
}

function suggestCropFilename(origName, fmt) {
  const base = (origName || 'waveform').replace(/\.[^.]+$/, '');
  return `${base}_crop.${fmt}`;
}

function setCropFormat(fmt) {
  const wf = app.waveform;
  if (fmt === 'bin' && wf && !wf.supportsBinaryCrop) fmt = 'csv';
  app.cropFormat = fmt;

  $('cropFmtBin').classList.toggle('active', fmt === 'bin');
  $('cropFmtCsv').classList.toggle('active', fmt === 'csv');
  $('cropFmtJson').classList.toggle('active', fmt === 'json');
  $('cropFmtPng').classList.toggle('active', fmt === 'png');

  const isPng = fmt === 'png';
  $('cropRangeSection').style.display = isPng ? 'none' : 'block';
  $('cropSummaryBox').style.display = isPng ? 'none' : 'grid';
  $('btnCropConfirmText').textContent = `另存为 .${fmt}`;

  const curName = ($('cropFilename').value || '').trim();
  $('cropFilename').value = curName
    ? curName.replace(/\.(bin|csv|json|png)$/i, '') + '.' + fmt
    : suggestCropFilename(app.fileName, fmt);
  updateCropPreview();
}

function getSelectedCropChannelIndices() {
  return Array.from(document.querySelectorAll('#cropChannels input[type="checkbox"]:checked'))
    .map(el => parseInt(el.value, 10));
}

function updateCropPreview() {
  const wf = app.waveform;
  if (!wf) return;
  if (app.cropFormat === 'png') {
    $('cropError').style.display = 'none';
    $('btnCropConfirm').disabled = false;
    return;
  }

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
  const minPts = fmt === 'bin' ? MIN_CROP_POINTS : 2;
  let estSize = 0;
  if (fmt === 'bin') estSize = (wf.fileHdrSize || FILE_HDR_SIZE) + chIndices.length * ((wf.chHdrSize || CH_HDR_SIZE) + nPts * 4);
  else if (fmt === 'csv') estSize = nPts * (14 + chIndices.length * 11);
  else if (fmt === 'json') estSize = 512 + nPts * chIndices.length * 9;

  $('cropSumSize').textContent = chIndices.length > 0 && nPts > 0 ? (fmt === 'bin' ? '' : '~') + formatBytes(estSize) : '-';

  let errMsg = '';
  if (!Number.isFinite(startIdx) || !Number.isFinite(endIdx) || startIdx < 0 || endIdx > wf.nSamples) {
    errMsg = `采样点范围必须在 0 ~ ${wf.nSamples.toLocaleString()} 之间`;
  } else if (nPts < minPts) {
    errMsg = `该格式导出至少需要 ${minPts} 个采样点（当前 ${nPts} 点）`;
  } else if (chIndices.length === 0) {
    errMsg = '请至少选择一个通道';
  }

  const errEl = $('cropError');
  errEl.textContent = errMsg;
  errEl.style.display = errMsg ? 'block' : 'none';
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
  if (!wf) {
    showToast('请先打开一个波形文件', 'err');
    return;
  }

  const canBin = Boolean(wf.supportsBinaryCrop && app.rawBuffer);
  $('cropFmtBin').disabled = !canBin;
  $('cropFmtBinSub').textContent = canBin ? '原格式无损裁剪' : '仅 RIGOL .bin 源文件可用';
  if (!canBin && app.cropFormat === 'bin') app.cropFormat = 'csv';

  const curRange = getCursorSampleRange();
  const viewRange = getVisibleSampleRange();
  const dt = wf.sampleInterval;

  $('cropPresetCursors').disabled = !curRange;
  $('cropPresetCursorsSub').textContent = curRange
    ? `${(curRange.endIdx - curRange.startIdx).toLocaleString()} 点 · ${formatTime((curRange.endIdx - curRange.startIdx) * dt)}`
    : '未启用光标';
  $('cropPresetViewSub').textContent =
    `${(viewRange.endIdx - viewRange.startIdx).toLocaleString()} 点 · ${formatTime((viewRange.endIdx - viewRange.startIdx) * dt)}`;

  $('cropStartIdx').max = Math.max(0, wf.nSamples - 2);
  $('cropEndIdx').max = wf.nSamples;

  const chBox = $('cropChannels');
  chBox.innerHTML = '';
  const anyEnabled = wf.channels.some(c => c.enabled);
  wf.channels.forEach((ch, idx) => {
    const checked = anyEnabled ? ch.enabled : true;
    const label = document.createElement('label');
    label.className = 'crop-ch-chip' + (checked ? ' selected' : '');
    label.innerHTML = `
      <input type="checkbox" value="${idx}" ${checked ? 'checked' : ''}>
      <span class="swatch" style="background:${getChColor(ch.chNumber)}"></span>
      <span>${ch.name}</span>
    `;
    const input = label.querySelector('input');
    input.addEventListener('change', () => {
      label.classList.toggle('selected', input.checked);
      updateCropPreview();
    });
    chBox.appendChild(label);
  });

  $('cropFilename').value = suggestCropFilename(app.fileName, app.cropFormat);
  setCropFormat(app.cropFormat);
  applyCropPreset(curRange ? 'cursors' : 'view');
  $('cropModal').style.display = 'grid';
}

function closeCropModal() {
  $('cropModal').style.display = 'none';
}

async function saveCroppedOutput() {
  const wf = app.waveform;
  if (!wf) return;
  const fmt = app.cropFormat;
  const ext = '.' + fmt;
  const startIdx = parseInt($('cropStartIdx').value, 10);
  const endIdx = parseInt($('cropEndIdx').value, 10);
  const channelIndices = getSelectedCropChannelIndices();
  let outName = ($('cropFilename').value || '').trim() || suggestCropFilename(app.fileName, fmt);
  if (!outName.toLowerCase().endsWith(ext)) outName += ext;

  try {
    let blob, byteLen;
    if (fmt === 'png') {
      const canvases = app.charts
        .filter(c => c.isOverlay || (c.channel && c.channel.enabled))
        .map(c => c.canvas);
      if (app.fftVisible && $('fftCanvas')) canvases.push($('fftCanvas'));
      blob = await compositeChartsToPngBlob(canvases, `${app.fileName} — ${$('timeReadout').textContent}`);
      byteLen = blob.size;
    } else if (fmt === 'csv') {
      const csvText = buildCroppedCsv(wf, { startIdx, endIdx, channelIndices });
      blob = new Blob([csvText], { type: 'text/csv;charset=utf-8' });
      byteLen = blob.size;
    } else if (fmt === 'json') {
      const jsonText = buildCroppedJson(wf, { startIdx, endIdx, channelIndices });
      blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
      byteLen = blob.size;
    } else {
      const outBuf = buildCroppedRigolBin(app.rawBuffer, wf, { startIdx, endIdx, channelIndices });
      blob = new Blob([outBuf], { type: 'application/octet-stream' });
      byteLen = outBuf.byteLength;
    }

    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = outName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    closeCropModal();
    showToast(`已导出 ${outName}（${formatBytes(byteLen)}）`, 'ok');
  } catch (err) {
    console.error(err);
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
    syncGlobalZoom(
      Math.max(0, Math.min(wf.nSamples - 1, prevZoom.tStart)),
      Math.max(1, Math.min(wf.nSamples, prevZoom.tEnd))
    );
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
$('btnAppendFile').addEventListener('click', () => $('appendFileInput').click());

$('fileInput').addEventListener('change', (e) => {
  if (e.target.files[0]) loadFile(e.target.files[0], { append: false });
  e.target.value = '';
});
$('appendFileInput').addEventListener('change', (e) => {
  if (e.target.files[0]) loadFile(e.target.files[0], { append: true });
  e.target.value = '';
});

// Drag & Drop anywhere on window
let dragCounter = 0;
window.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragCounter++;
  if (app.waveform) $('dropOverlay').style.display = 'grid';
  else $('dropZone').classList.add('drag-over');
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('dragleave', (e) => {
  e.preventDefault();
  dragCounter = Math.max(0, dragCounter - 1);
  if (dragCounter === 0) {
    $('dropOverlay').style.display = 'none';
    $('dropZone').classList.remove('drag-over');
  }
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragCounter = 0;
  $('dropOverlay').style.display = 'none';
  $('dropZone').classList.remove('drag-over');
  const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (!file) return;
  if (app.waveform) {
    app.pendingDropFile = file;
    $('dropActionFileName').textContent = file.name;
    $('dropActionModal').style.display = 'grid';
  } else {
    loadFile(file, { append: false });
  }
});

$('btnDropActionClose').addEventListener('click', () => { $('dropActionModal').style.display = 'none'; app.pendingDropFile = null; });
$('btnDropActionReplace').addEventListener('click', () => {
  const f = app.pendingDropFile;
  $('dropActionModal').style.display = 'none';
  app.pendingDropFile = null;
  if (f) loadFile(f, { append: false });
});
$('btnDropActionAppend').addEventListener('click', () => {
  const f = app.pendingDropFile;
  $('dropActionModal').style.display = 'none';
  app.pendingDropFile = null;
  if (f) loadFile(f, { append: true });
});

// Toolbar buttons
$('btnFullZoom').addEventListener('click', setFullZoom);
$('btnLockY').addEventListener('click', toggleYLock);
$('btnOverlay').addEventListener('click', toggleOverlayMode);
$('btnTimeMode').addEventListener('click', toggleTimeAxisMode);
$('btnFft').addEventListener('click', toggleFFT);
$('btnMath').addEventListener('click', openMathModal);
$('btnCropSave').addEventListener('click', openCropModal);

// Sidebar toggles
$('btnToggleLeft').addEventListener('click', () => {
  document.querySelector('main').classList.toggle('left-collapsed');
  $('btnToggleLeft').classList.toggle('active');
  resizeChartsSoon();
});
$('btnToggleRight').addEventListener('click', () => {
  document.querySelector('main').classList.toggle('right-collapsed');
  $('btnToggleRight').classList.toggle('active');
  resizeChartsSoon();
});

// Cursors toggle
$('btnToggleCursors').addEventListener('click', () => {
  if (!app.waveform) return;
  app.cursors.enabled = !app.cursors.enabled;
  const btn = $('btnToggleCursors');
  btn.classList.toggle('active', app.cursors.enabled);
  btn.textContent = app.cursors.enabled ? '关闭光标' : '启用光标';
  $('cursorReadout').style.display = app.cursors.enabled ? 'block' : 'none';
  if (app.cursors.enabled) {
    initCursorsForNewWaveform(true);
    updateCursorReadout();
  }
  drawAllCharts();
});

// Outlier filter
$('outlierLimit').addEventListener('change', (e) => reparseWithOutlierLimit(e.target.value));

// FFT controls
$('fftChSelect').addEventListener('change', (e) => { app.fftChannelIdx = parseInt(e.target.value, 10) || 0; drawFFTIfVisible(); });
$('fftWinSelect').addEventListener('change', drawFFTIfVisible);
$('fftScaleSelect').addEventListener('change', drawFFTIfVisible);

// Export modal controls
$('btnCropClose').addEventListener('click', closeCropModal);
$('btnCropCancel').addEventListener('click', closeCropModal);
$('btnCropConfirm').addEventListener('click', saveCroppedOutput);
$('cropFmtBin').addEventListener('click', () => setCropFormat('bin'));
$('cropFmtCsv').addEventListener('click', () => setCropFormat('csv'));
$('cropFmtJson').addEventListener('click', () => setCropFormat('json'));
$('cropFmtPng').addEventListener('click', () => setCropFormat('png'));
$('cropPresetCursors').addEventListener('click', () => applyCropPreset('cursors'));
$('cropPresetView').addEventListener('click', () => applyCropPreset('view'));
$('cropStartIdx').addEventListener('input', updateCropPreview);
$('cropEndIdx').addEventListener('input', updateCropPreview);
$('cropSelectAllCh').addEventListener('click', () => {
  document.querySelectorAll('#cropChannels input[type="checkbox"]').forEach(el => {
    el.checked = true;
    el.closest('.crop-ch-chip').classList.add('selected');
  });
  updateCropPreview();
});

// Channel config modal
$('btnChCfgClose').addEventListener('click', closeChCfgModal);
$('btnChCfgSave').addEventListener('click', saveChCfg);
$('btnChCfgReset').addEventListener('click', () => {
  $('chCfgScale').value = '1';
  $('chCfgOffset').value = '0';
});
document.querySelectorAll('.probe-chip').forEach(btn => {
  btn.addEventListener('click', () => { $('chCfgScale').value = btn.dataset.scale; });
});

// Math modal
$('btnMathClose').addEventListener('click', closeMathModal);
$('btnMathCancel').addEventListener('click', closeMathModal);
$('btnMathConfirm').addEventListener('click', confirmCreateMathChannel);
$('mathOp').addEventListener('change', updateMathOpVisibility);

// Raw modal
$('btnRawClose').addEventListener('click', closeRawModal);
$('btnRawCancel').addEventListener('click', closeRawModal);
$('btnRawConfirm').addEventListener('click', confirmRawImport);

// Keyboard shortcuts
window.addEventListener('keydown', (e) => {
  const tag = (e.target && e.target.tagName || '').toLowerCase();
  const inInput = tag === 'input' || tag === 'textarea' || tag === 'select';
  if (e.key === 'Escape') {
    closeCropModal();
    closeChCfgModal();
    closeMathModal();
    closeRawModal();
    $('dropActionModal').style.display = 'none';
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    if (app.waveform) {
      e.preventDefault();
      openCropModal();
    }
    return;
  }
  if (inInput || !app.waveform) return;
  const k = e.key.toLowerCase();
  if (k === 'f') setFullZoom();
  else if (k === 'c') $('btnToggleCursors').click();
  else if (k === 'l') toggleYLock();
  else if (k === 'o') toggleOverlayMode();
  else if (k === 't') toggleTimeAxisMode();
  else if (k === 's') toggleFFT();
  else if (k === 'm') openMathModal();
});

window.addEventListener('resize', resizeChartsSoon);
