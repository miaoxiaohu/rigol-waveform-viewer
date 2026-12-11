// ============================================================
// WORKSPACE SESSION SNAPSHOT (.wvproj + localStorage auto-memory)
// Saves & restores channel config, cursors, bookmarks, decoders,
// zoom window, view modes, and math channel specs.
// ============================================================

const SESSION_SCHEMA_VERSION = 1;

function getWaveformFingerprint(wf, fileName) {
  if (!wf) return '';
  return `wv_sess_${fileName || 'unknown'}_${wf.nSamples}_${Math.round(wf.sampleRate || 0)}_${wf.channels.length}`;
}

function buildSessionSnapshot(state) {
  const wf = state && state.waveform;
  if (!wf) throw new Error('尚未加载波形文件，无法保存工作区');
  return {
    schema: 'waveform-viewer-project',
    version: SESSION_SCHEMA_VERSION,
    savedAt: new Date().toISOString(),
    fileName: state.fileName || '',
    nSamples: wf.nSamples,
    sampleRate: wf.sampleRate,
    view: {
      globalZoom: state.globalZoom ? { tStart: state.globalZoom.tStart, tEnd: state.globalZoom.tEnd } : null,
      overlayMode: Boolean(state.overlayMode),
      normalizeOverlay: Boolean(state.normalizeOverlay),
      yLocked: Boolean(state.yLocked),
      timeAxisMode: state.timeAxisMode || 'relative',
      fftVisible: Boolean(state.fftVisible),
      xyVisible: Boolean(state.xyVisible),
    },
    cursors: state.cursors ? {
      enabled: Boolean(state.cursors.enabled),
      t1Idx: state.cursors.t1Idx,
      t2Idx: state.cursors.t2Idx,
    } : null,
    channels: wf.channels.map(ch => ({
      name: ch.name,
      unit: ch.unit || 'V',
      scale: Number.isFinite(ch.scale) ? ch.scale : 1,
      offset: Number.isFinite(ch.offset) ? ch.offset : 0,
      enabled: ch.enabled !== false,
      isMath: Boolean(ch.isMath),
      mathSpec: ch.mathSpec || null,
      isRef: Boolean(ch.isRef),
    })),
    markers: (state.markers || []).map(m => ({ idx: m.idx, label: m.label })),
    decoders: (state.decoders || []).map(d => ({
      protocol: d.protocol,
      ch1Idx: d.ch1Idx,
      ch2Idx: d.ch2Idx,
      ch3Idx: d.ch3Idx,
      ch4Idx: d.ch4Idx,
      spiMode: d.spiMode || 0,
      baudRate: d.baudRate || 115200,
      radix: d.radix || 'hex',
      threshold: Number.isFinite(d.threshold) ? d.threshold : null,
    })),
  };
}

function applySessionSnapshotToWaveform(wf, state, snap) {
  if (!wf || !snap || snap.schema !== 'waveform-viewer-project') return false;
  if (Array.isArray(snap.channels)) {
    for (let i = 0; i < Math.min(wf.channels.length, snap.channels.length); i++) {
      const src = snap.channels[i];
      if (!src || src.isMath || src.isRef) continue;
      const ch = wf.channels[i];
      if (src.name) ch.name = src.name;
      if (src.unit) ch.unit = src.unit;
      if (Number.isFinite(src.scale) && src.scale !== 0) ch.scale = src.scale;
      if (Number.isFinite(src.offset)) ch.offset = src.offset;
      if (typeof src.enabled === 'boolean') ch.enabled = src.enabled;
    }
    // Recreate saved math channels if createMathChannel is available
    if (typeof createMathChannel === 'function') {
      for (const mc of snap.channels) {
        if (mc && mc.isMath && mc.mathSpec && !wf.channels.some(c => c.isMath && c.name === mc.name)) {
          try {
            const created = createMathChannel(wf, mc.mathSpec);
            if (mc.name) created.name = mc.name;
            if (mc.unit) created.unit = mc.unit;
            created.enabled = mc.enabled !== false;
            created.mathSpec = mc.mathSpec;
            wf.channels.push(created);
          } catch (_) {}
        }
      }
    }
  }
  if (snap.view && state) {
    if (snap.view.globalZoom) {
      const ts = Math.max(0, Math.min(wf.nSamples - 2, snap.view.globalZoom.tStart || 0));
      const te = Math.max(ts + 2, Math.min(wf.nSamples, snap.view.globalZoom.tEnd || wf.nSamples));
      state.globalZoom = { tStart: ts, tEnd: te };
    }
    if (typeof snap.view.overlayMode === 'boolean') state.overlayMode = snap.view.overlayMode;
    if (typeof snap.view.normalizeOverlay === 'boolean') state.normalizeOverlay = snap.view.normalizeOverlay;
    if (typeof snap.view.yLocked === 'boolean') state.yLocked = snap.view.yLocked;
    if (snap.view.timeAxisMode) state.timeAxisMode = snap.view.timeAxisMode;
  }
  if (snap.cursors && state && state.cursors) {
    state.cursors.enabled = Boolean(snap.cursors.enabled);
    if (Number.isFinite(snap.cursors.t1Idx)) state.cursors.t1Idx = Math.max(0, Math.min(wf.nSamples - 1, snap.cursors.t1Idx));
    if (Number.isFinite(snap.cursors.t2Idx)) state.cursors.t2Idx = Math.max(0, Math.min(wf.nSamples - 1, snap.cursors.t2Idx));
  }
  if (Array.isArray(snap.markers) && state) {
    state.markers = snap.markers
      .filter(m => Number.isFinite(m.idx) && m.idx >= 0 && m.idx < wf.nSamples)
      .map((m, i) => ({ id: Date.now() + i, idx: Math.round(m.idx), label: String(m.label || `M${i + 1}`) }));
  }
  if (Array.isArray(snap.decoders) && state) {
    state.decoders = snap.decoders.map((d, i) => ({
      id: Date.now() + i + Math.random(),
      seq: i + 1,
      protocol: d.protocol || 'uart',
      ch1Idx: Number.isInteger(d.ch1Idx) ? d.ch1Idx : 0,
      ch2Idx: Number.isInteger(d.ch2Idx) ? d.ch2Idx : -1,
      ch3Idx: Number.isInteger(d.ch3Idx) ? d.ch3Idx : -1,
      ch4Idx: Number.isInteger(d.ch4Idx) ? d.ch4Idx : -1,
      spiMode: d.spiMode || 0,
      channelIdx: Number.isInteger(d.ch1Idx) ? d.ch1Idx : 0,
      baudRate: d.baudRate || 115200,
      radix: d.radix || 'hex',
      threshold: Number.isFinite(d.threshold) ? d.threshold : NaN,
      frames: [],
    }));
    state.decoderSeq = state.decoders.length + 1;
  }
  return true;
}

function autoSaveSessionToStorage(state) {
  try {
    if (!state || !state.waveform) return;
    const key = getWaveformFingerprint(state.waveform, state.fileName);
    if (!key) return;
    const snap = buildSessionSnapshot(state);
    localStorage.setItem(key, JSON.stringify(snap));
  } catch (_) {}
}

function loadAutoSavedSession(wf, fileName) {
  try {
    const key = getWaveformFingerprint(wf, fileName);
    if (!key) return null;
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function formatHexPreview(buffer, maxBytes = 64) {
  if (!buffer) return '';
  const u8 = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, maxBytes));
  const lines = [];
  for (let i = 0; i < u8.length; i += 16) {
    const off = i.toString(16).toUpperCase().padStart(4, '0');
    const hexParts = [];
    let ascii = '';
    for (let j = 0; j < 16; j++) {
      if (i + j < u8.length) {
        const b = u8[i + j];
        hexParts.push(b.toString(16).toUpperCase().padStart(2, '0'));
        ascii += (b >= 0x20 && b <= 0x7E) ? String.fromCharCode(b) : '.';
      } else {
        hexParts.push('  ');
      }
    }
    lines.push(`${off}: ${hexParts.join(' ')}  |${ascii}|`);
  }
  return lines.join('\n');
}
