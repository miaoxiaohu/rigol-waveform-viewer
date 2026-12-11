// ============================================================
// GW INSTEK BINARY PARSER (.lsf: key,value; header + #<n><len> binary block)
// Supports GDS-1000B / GDS-2000E / GDS-3000 / MDO-2000E series
// ============================================================

function findGwInstekPayloadStart(u8) {
  const limit = Math.min(u8.length - 4, 4096);
  for (let i = 20; i < limit; i++) {
    if (u8[i] === 0x23) { // '#'
      const nd = u8[i + 1] - 0x30;
      if (nd >= 1 && nd <= 9 && i + 2 + nd <= u8.length) {
        let ok = true;
        for (let k = 0; k < nd; k++) {
          const c = u8[i + 2 + k];
          if (c < 0x30 || c > 0x39) { ok = false; break; }
        }
        if (ok) return i;
      }
    }
  }
  return -1;
}

function isGwInstekLsf(buffer, filename) {
  if (!buffer || buffer.byteLength < 64) return false;
  const u8 = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 2048));
  const head = readAsciiString(u8, 0, Math.min(u8.length, 512));
  const hasKeywords = /(Memory Length|Vertical Scale|Sampling Period|Horizontal Scale)/i.test(head) &&
    head.includes(',') && head.includes(';');
  if (!hasKeywords) return false;
  return findGwInstekPayloadStart(u8) > 0 || (filename && /\.lsf$/i.test(filename));
}

function parseGwInstekLsf(buffer) {
  const u8 = new Uint8Array(buffer);
  const hashPos = findGwInstekPayloadStart(u8);
  if (hashPos < 0) throw new Error('不是有效的 GW Instek .lsf 文件（未找到二进制数据块）');

  const headerText = decodeTextBuffer(buffer.slice(0, hashPos));
  const meta = {};
  for (const rawPair of headerText.split(/[;\r\n]+/)) {
    const idx = rawPair.indexOf(',');
    if (idx <= 0) continue;
    const key = rawPair.slice(0, idx).trim().toLowerCase();
    const val = rawPair.slice(idx + 1).trim();
    if (key) meta[key] = val;
  }

  const nd = u8[hashPos + 1] - 0x30;
  let byteLen = 0;
  for (let k = 0; k < nd; k++) byteLen = byteLen * 10 + (u8[hashPos + 2 + k] - 0x30);
  const dataStart = hashPos + 2 + nd;
  const availBytes = Math.min(byteLen > 0 ? byteLen : buffer.byteLength - dataStart, buffer.byteLength - dataStart);
  if (availBytes <= 0) throw new Error('GW Instek .lsf 数据区为空');

  const memLen = parseInt(meta['memory length'] || '0', 10) || 0;
  const vScale = parseFloat(meta['vertical scale'] || '1') || 1;
  const vPos = parseFloat(meta['vertical position'] || '0') || 0;
  const dt = parseFloat(meta['sampling period'] || '0') || 0;
  const hScale = parseFloat(meta['horizontal scale'] || '0') || 0;
  const hPos = parseFloat(meta['horizontal position'] || '0') || 0;
  const vUnit = meta['vertical units'] || 'V';
  const source = meta['source'] || 'CH1';
  const model = meta['model'] || meta['firmware'] || 'GW Instek';

  const dv = new DataView(buffer);
  const isFloat = /float/i.test(meta['format'] || '');
  let bytesPerSample = 2;
  if (isFloat) bytesPerSample = 4;
  else if (memLen > 0 && availBytes >= memLen && availBytes < memLen * 2) bytesPerSample = 1;

  const count = memLen > 0 ? Math.min(memLen, Math.floor(availBytes / bytesPerSample)) : Math.floor(availBytes / bytesPerSample);
  if (count <= 0) throw new Error('GW Instek .lsf 采样点数为 0');

  const sampleInterval = dt > 0 ? dt : (hScale > 0 ? (hScale * 10) / count : 1e-6);
  const samples = new Float32Array(count);
  if (bytesPerSample === 4) {
    for (let i = 0; i < count; i++) samples[i] = dv.getFloat32(dataStart + i * 4, true);
  } else if (bytesPerSample === 2) {
    // GDS int16: 25 codes per division (or 256 in 16-bit high-res; standard GDS-2000E uses 25 codes/div in int16 LE or BE)
    // Check endianness heuristic: small int16 values in LE vs BE
    let leMag = 0, beMag = 0;
    const probeN = Math.min(count, 64);
    for (let i = 0; i < probeN; i++) {
      leMag += Math.abs(dv.getInt16(dataStart + i * 2, true));
      beMag += Math.abs(dv.getInt16(dataStart + i * 2, false));
    }
    const le = leMag <= beMag;
    const scaleFactor = vScale / 25.0;
    for (let i = 0; i < count; i++) {
      samples[i] = dv.getInt16(dataStart + i * 2, le) * scaleFactor - vPos;
    }
  } else {
    const scaleFactor = vScale / 25.0;
    for (let i = 0; i < count; i++) {
      samples[i] = dv.getInt8(dataStart + i) * scaleFactor - vPos;
    }
  }

  const st = computeStatsFromArray(samples);
  return normalizeWaveform({
    format: { name: 'GW Instek .lsf', desc: 'GW Instek GDS/MDO Binary' },
    parserId: 'gwinstek-lsf',
    model,
    serial: null,
    date: meta['date'] || null,
    time: meta['time'] || null,
    fileSize: buffer.byteLength,
    sampleInterval,
    tOrigin: Number.isFinite(hPos) ? hPos : 0,
    supportsBinaryCrop: false,
    supportsOutlierFilter: false,
    channels: [{
      name: source,
      chNumber: parseInt(source.replace(/\D/g, ''), 10) || 1,
      unit: vUnit.slice(0, 8) || 'V',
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
    }],
  });
}
