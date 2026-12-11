// ============================================================
// ROHDE & SCHWARZ BINARY PARSER (.bin / .wfm.bin)
// Supports R&S RTB2000 / RTM3000 / RTA4000 / RTO / MXO self-describing
// binary header ("R&S" / "RSWFM" magic + float32/int16 multi-channel payload)
// ============================================================

function isRsBin(buffer) {
  if (!buffer || buffer.byteLength < 64) return false;
  const u8 = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 32));
  const m = readAsciiString(u8, 0, 8);
  return m.startsWith('RSWFM') || m.startsWith('R&S');
}

function parseRsBin(buffer) {
  if (!isRsBin(buffer)) throw new Error('不是有效的 Rohde & Schwarz .bin 文件');
  const u8 = new Uint8Array(buffer);
  const dv = new DataView(buffer);

  // Check if ASCII key=value header precedes binary payload (terminated by \0 or "#")
  let hdrEnd = -1;
  const scanLimit = Math.min(buffer.byteLength, 4096);
  for (let i = 8; i < scanLimit; i++) {
    if (u8[i] === 0 && i >= 32) {
      hdrEnd = i + 1;
      // Align to 4 bytes
      hdrEnd = (hdrEnd + 3) & ~3;
      break;
    }
  }

  let sampleInterval = 1e-6;
  let tOrigin = 0;
  let nCh = 1;
  let nPoints = 0;
  let dataOffset = 64;
  let model = 'Rohde & Schwarz';
  let chNames = [];
  let bytesPerSample = 4;

  if (hdrEnd > 0 && hdrEnd < buffer.byteLength) {
    const headerText = decodeTextBuffer(buffer.slice(0, hdrEnd));
    if (headerText.includes('=') || headerText.includes(':')) {
      const kv = {};
      for (const line of headerText.split(/[\r\n;]+/)) {
        const m = line.match(/^([^=:]+)[=:](.+)$/);
        if (m) kv[m[1].trim().toLowerCase()] = m[2].trim();
      }
      if (kv['model']) model = kv['model'];
      if (kv['xincrement'] || kv['resolution']) {
        const v = parseFloat(kv['xincrement'] || kv['resolution']);
        if (v > 0 && Number.isFinite(v)) sampleInterval = v;
      } else if (kv['samplerate']) {
        const sr = parseFloat(kv['samplerate']);
        if (sr > 0 && Number.isFinite(sr)) sampleInterval = 1 / sr;
      }
      if (kv['xorigin'] || kv['xstart']) {
        const xo = parseFloat(kv['xorigin'] || kv['xstart']);
        if (Number.isFinite(xo)) tOrigin = xo;
      }
      if (kv['channels']) nCh = Math.max(1, Math.min(16, parseInt(kv['channels'], 10) || 1));
      if (kv['points'] || kv['recordlength']) nPoints = parseInt(kv['points'] || kv['recordlength'], 10) || 0;
      if (kv['format'] && /int16/i.test(kv['format'])) bytesPerSample = 2;
      if (kv['names']) chNames = kv['names'].split(',').map(s => s.trim()).filter(Boolean);
      dataOffset = hdrEnd;
    }
  }

  if (dataOffset === 64 && buffer.byteLength > 64) {
    // Fixed 64-byte compact RSWFM binary header fallback:
    // +0: "RSWFM\0\0\0", +8: uint32 nCh, +12: uint32 nPoints, +16: float64 dt, +24: float64 tOrigin, +32: char[32] model
    const hdrNCh = dv.getUint32(8, true);
    const hdrNPts = dv.getUint32(12, true);
    const hdrDt = dv.getFloat64(16, true);
    const hdrTOrig = dv.getFloat64(24, true);
    if (hdrNCh >= 1 && hdrNCh <= 16 && hdrNPts >= 2) {
      nCh = hdrNCh;
      nPoints = hdrNPts;
      if (Number.isFinite(hdrDt) && hdrDt > 0) sampleInterval = hdrDt;
      if (Number.isFinite(hdrTOrig)) tOrigin = hdrTOrig;
      const mStr = readAsciiString(u8, 32, 32);
      if (mStr) model = mStr;
    }
  }

  const availBytes = buffer.byteLength - dataOffset;
  const maxPts = Math.floor(availBytes / (nCh * bytesPerSample));
  const count = nPoints > 0 ? Math.min(nPoints, maxPts) : maxPts;
  if (count <= 0) throw new Error('Rohde & Schwarz .bin 采样点数为 0');

  const channels = [];
  for (let c = 0; c < nCh; c++) {
    const samples = new Float32Array(count);
    const chStart = dataOffset + c * count * bytesPerSample;
    if (bytesPerSample === 4) {
      for (let i = 0; i < count; i++) samples[i] = dv.getFloat32(chStart + i * 4, true);
    } else {
      for (let i = 0; i < count; i++) samples[i] = dv.getInt16(chStart + i * 2, true) / 32768.0;
    }
    const st = computeStatsFromArray(samples);
    channels.push({
      name: chNames[c] || `CH${c + 1}`,
      chNumber: c + 1,
      unit: 'V',
      kind: 'analog',
      scale: 1,
      offset: 0,
      samples,
      min: st.min,
      max: st.max,
      mean: st.mean,
      std: st.std,
      xIncrement: sampleInterval,
      sampleInterval,
      enabled: true,
    });
  }

  return normalizeWaveform({
    format: { name: 'R&S .bin', desc: 'Rohde & Schwarz Binary' },
    parserId: 'rs-bin',
    model,
    serial: null,
    date: null,
    time: null,
    fileSize: buffer.byteLength,
    sampleInterval,
    tOrigin,
    supportsBinaryCrop: false,
    supportsOutlierFilter: false,
    channels,
  });
}
