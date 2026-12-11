// ============================================================
// PARSER UTILITIES & UNIFIED WAVEFORM IR
// ============================================================

function clipOutliers(arr, maxAbsVolt = 100) {
  const hasLimit = Number.isFinite(maxAbsVolt) && maxAbsVolt > 0;
  const out = new Float32Array(arr.length);
  let nOut = 0;
  let sum = 0, sumSq = 0;
  let mn = Infinity, mx = -Infinity;
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    if (Number.isFinite(v) && (!hasLimit || Math.abs(v) < maxAbsVolt)) {
      out[i] = v;
      sum += v;
      sumSq += v * v;
      if (v < mn) mn = v;
      if (v > mx) mx = v;
    } else {
      out[i] = NaN;
      nOut++;
    }
  }
  const nValid = arr.length - nOut;
  if (nValid === 0) {
    return { values: out, originalCount: arr.length, nOutliers: nOut, min: 0, max: 0, mean: 0, std: 0 };
  }
  const mean = sum / nValid;
  const variance = sumSq / nValid - mean * mean;
  const std = Math.sqrt(Math.max(0, variance));
  return {
    values: out,
    originalCount: arr.length,
    nOutliers: nOut,
    min: mn,
    max: mx,
    mean,
    std,
  };
}

function computeStatsFromArray(arr) {
  let sum = 0, sumSq = 0, n = 0, mn = Infinity, mx = -Infinity;
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    if (Number.isFinite(v)) {
      if (v < mn) mn = v;
      if (v > mx) mx = v;
      sum += v;
      sumSq += v * v;
      n++;
    }
  }
  if (n === 0) return { min: 0, max: 0, mean: 0, std: 0, nValid: 0 };
  const mean = sum / n;
  const std = Math.sqrt(Math.max(0, sumSq / n - mean * mean));
  return { min: mn, max: mx, mean, std, nValid: n };
}

function getChannelDisplayValue(ch, idx) {
  const raw = ch.samples[idx];
  if (!Number.isFinite(raw)) return NaN;
  const scale = Number.isFinite(ch.scale) ? ch.scale : 1;
  const offset = Number.isFinite(ch.offset) ? ch.offset : 0;
  return raw * scale + offset;
}

function readAsciiString(u8, start, len) {
  let end = Math.min(u8.length, start + len);
  let out = '';
  for (let i = start; i < end; i++) {
    const c = u8[i];
    if (c === 0) break;
    if (c >= 0x20 && c <= 0x7E) out += String.fromCharCode(c);
  }
  return out.trim();
}

function decodeTextBuffer(buffer) {
  const u8 = new Uint8Array(buffer);
  // Strip UTF-8 BOM if present
  let offset = 0;
  if (u8.length >= 3 && u8[0] === 0xEF && u8[1] === 0xBB && u8[2] === 0xBF) {
    offset = 3;
  }
  if (typeof TextDecoder !== 'undefined') {
    return new TextDecoder('utf-8', { fatal: false }).decode(u8.subarray(offset));
  }
  let s = '';
  for (let i = offset; i < u8.length; i++) s += String.fromCharCode(u8[i]);
  return s;
}

function normalizeWaveform(wf) {
  if (!wf || !Array.isArray(wf.channels) || wf.channels.length === 0) {
    throw new Error('未在文件中找到有效通道数据');
  }
  let minN = wf.channels[0].samples.length;
  for (const ch of wf.channels) {
    if (ch.samples.length < minN) minN = ch.samples.length;
  }
  if (minN <= 0) throw new Error('通道采样点数为 0');

  for (let i = 0; i < wf.channels.length; i++) {
    const ch = wf.channels[i];
    if (ch.samples.length > minN) {
      ch.samples = ch.samples.subarray ? ch.samples.subarray(0, minN) : ch.samples.slice(0, minN);
    }
    if (!ch.chNumber) ch.chNumber = i + 1;
    if (!ch.name) ch.name = 'CH' + ch.chNumber;
    if (!ch.unit) ch.unit = ch.kind === 'digital' ? 'logic' : 'V';
    if (!ch.kind) ch.kind = 'analog';
    if (!Number.isFinite(ch.scale)) ch.scale = 1;
    if (!Number.isFinite(ch.offset)) ch.offset = 0;
    if (ch.enabled === undefined) ch.enabled = true;
    if (!Number.isFinite(ch.sampleInterval) || ch.sampleInterval <= 0) {
      ch.sampleInterval = wf.sampleInterval > 0 ? wf.sampleInterval : 1.0;
    }
    if (!Number.isFinite(ch.xIncrement) || ch.xIncrement <= 0) {
      ch.xIncrement = ch.sampleInterval;
    }
    if (!Number.isFinite(ch.min) || !Number.isFinite(ch.max)) {
      const st = computeStatsFromArray(ch.samples);
      ch.min = st.min;
      ch.max = st.max;
      ch.mean = st.mean;
      ch.std = st.std;
    }
  }

  const sampleInterval = (wf.sampleInterval && wf.sampleInterval > 0)
    ? wf.sampleInterval
    : (wf.channels[0].sampleInterval > 0 ? wf.channels[0].sampleInterval : 1.0);
  wf.sampleInterval = sampleInterval;
  wf.sampleRate = 1.0 / sampleInterval;
  wf.nSamples = minN;
  wf.nPoints = wf.nPoints || minN;
  wf.nWaveforms = wf.channels.length;
  wf.duration = minN * sampleInterval;
  wf.tOrigin = Number.isFinite(wf.tOrigin) ? wf.tOrigin : 0;
  wf.supportsBinaryCrop = Boolean(wf.supportsBinaryCrop);
  wf.supportsOutlierFilter = Boolean(wf.supportsOutlierFilter);
  return wf;
}
