// ============================================================
// TELEDYNE LECROY BINARY PARSER (.trc: "WAVEDESC" template)
// Supports LECROY_2_2 / LECROY_2_3, BE/LE, 8-bit/16-bit, optional SCPI #9 prefix
// ============================================================

function findLeCroyWaveDescOffset(u8) {
  const limit = Math.min(u8.length - 8, 64);
  for (let i = 0; i <= limit; i++) {
    if (
      u8[i] === 0x57 && u8[i + 1] === 0x41 && u8[i + 2] === 0x56 && u8[i + 3] === 0x45 &&
      u8[i + 4] === 0x44 && u8[i + 5] === 0x45 && u8[i + 6] === 0x53 && u8[i + 7] === 0x43
    ) {
      return i; // "WAVEDESC"
    }
  }
  return -1;
}

function isLeCroyTrc(buffer) {
  if (!buffer || buffer.byteLength < 346) return false;
  const u8 = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 72));
  return findLeCroyWaveDescOffset(u8) >= 0;
}

function parseLeCroyTrc(buffer) {
  const u8 = new Uint8Array(buffer);
  const base = findLeCroyWaveDescOffset(u8);
  if (base < 0 || base + 346 > buffer.byteLength) {
    throw new Error('不是有效的 Teledyne LeCroy .trc 文件（未找到 WAVEDESC 头）');
  }
  const dv = new DataView(buffer);

  // COMM_ORDER at +34: 0 = HIFIRST (big-endian), 1 = LOFIRST (little-endian)
  const commOrderBE = dv.getUint16(base + 34, false);
  const commOrderLE = dv.getUint16(base + 34, true);
  const le = commOrderLE === 1 || (commOrderBE !== 0 && commOrderLE !== 0);

  const commType = dv.getUint16(base + 32, le); // 0 = byte (int8), 1 = word (int16)
  const waveDescLen = dv.getInt32(base + 36, le);
  const userTextLen = dv.getInt32(base + 40, le);
  const resDesc1 = dv.getInt32(base + 44, le);
  const trigTimeLen = dv.getInt32(base + 48, le);
  const risTimeLen = dv.getInt32(base + 52, le);
  const waveArray1Len = dv.getInt32(base + 60, le);

  const templateName = readAsciiString(u8, base + 16, 16) || 'LECROY_2_3';
  const instrumentName = readAsciiString(u8, base + 76, 16) || 'LeCroy';
  const instrumentNumber = dv.getInt32(base + 92, le);
  const traceLabel = readAsciiString(u8, base + 96, 16);

  const waveArrayCount = dv.getInt32(base + 116, le);
  const verticalGain = dv.getFloat32(base + 156, le);
  const verticalOffset = dv.getFloat32(base + 160, le);
  const horizInterval = dv.getFloat32(base + 176, le);
  const horizOffset = dv.getFloat64(base + 180, le);
  const vertUnit = readAsciiString(u8, base + 196, 48) || 'V';

  // Timestamp at +296: float64 sec, byte min, byte hr, byte day, byte month, int16 year
  let date = null, time = null;
  if (base + 312 <= buffer.byteLength) {
    const sec = Math.floor(dv.getFloat64(base + 296, le));
    const min = u8[base + 304];
    const hr = u8[base + 305];
    const day = u8[base + 306];
    const mon = u8[base + 307];
    const yr = dv.getInt16(base + 308, le);
    if (yr >= 1980 && yr <= 2100 && mon >= 1 && mon <= 12 && day >= 1 && day <= 31) {
      const p2 = (v) => String(v).padStart(2, '0');
      date = `${yr}-${p2(mon)}-${p2(day)}`;
      time = `${p2(hr)}:${p2(min)}:${p2(Math.max(0, Math.min(59, sec)))}`;
    }
  }

  const waveSourceMap = { 0: 'C1', 1: 'C2', 2: 'C3', 3: 'C4', 9: 'UNKNOWN' };
  const waveSourceCode = base + 346 <= buffer.byteLength ? dv.getUint16(base + 344, le) : 0;
  const chName = traceLabel || waveSourceMap[waveSourceCode] || 'CH1';

  const dataOffset = base + Math.max(346, waveDescLen) + Math.max(0, userTextLen) +
    Math.max(0, resDesc1) + Math.max(0, trigTimeLen) + Math.max(0, risTimeLen);
  if (dataOffset >= buffer.byteLength) {
    throw new Error('LeCroy .trc 数据区偏移越界');
  }

  const bytesPerSample = commType === 1 ? 2 : 1;
  const availBytes = Math.min(waveArray1Len > 0 ? waveArray1Len : buffer.byteLength - dataOffset, buffer.byteLength - dataOffset);
  const maxCount = Math.floor(availBytes / bytesPerSample);
  const nPoints = waveArrayCount > 0 ? Math.min(waveArrayCount, maxCount) : maxCount;
  if (nPoints <= 0) throw new Error('LeCroy .trc 采样点数为 0');

  const gain = Number.isFinite(verticalGain) && verticalGain !== 0 ? verticalGain : 1;
  const vOff = Number.isFinite(verticalOffset) ? verticalOffset : 0;
  const samples = new Float32Array(nPoints);
  if (bytesPerSample === 2) {
    for (let i = 0; i < nPoints; i++) {
      samples[i] = dv.getInt16(dataOffset + i * 2, le) * gain - vOff;
    }
  } else {
    for (let i = 0; i < nPoints; i++) {
      samples[i] = dv.getInt8(dataOffset + i) * gain - vOff;
    }
  }

  const dt = Number.isFinite(horizInterval) && horizInterval > 0 ? horizInterval : 1e-6;
  const st = computeStatsFromArray(samples);
  return normalizeWaveform({
    format: { name: 'LeCroy .trc', desc: `Teledyne LeCroy (${templateName})` },
    parserId: 'lecroy-trc',
    model: instrumentName,
    serial: instrumentNumber > 0 ? String(instrumentNumber) : null,
    date,
    time,
    fileSize: buffer.byteLength,
    sampleInterval: dt,
    tOrigin: Number.isFinite(horizOffset) ? horizOffset : 0,
    supportsBinaryCrop: false,
    supportsOutlierFilter: false,
    channels: [{
      name: chName,
      chNumber: (waveSourceCode >= 0 && waveSourceCode <= 3) ? waveSourceCode + 1 : 1,
      unit: vertUnit.slice(0, 8) || 'V',
      kind: 'analog',
      scale: 1,
      offset: 0,
      samples,
      min: st.min,
      max: st.max,
      mean: st.mean,
      std: st.std,
      xIncrement: dt,
      sampleInterval: dt,
      enabled: true,
    }],
  });
}
