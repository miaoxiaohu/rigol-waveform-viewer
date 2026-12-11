// ============================================================
// TEKTRONIX PARSER (.isf & .wfm WFM#001/002/003)
// ============================================================

function isTektronixIsf(buffer, filename) {
  if (!buffer || buffer.byteLength < 40) return false;
  const head = readAsciiString(new Uint8Array(buffer, 0, Math.min(256, buffer.byteLength)), 0, 256);
  return (head.includes(':WFMPRE:') || head.includes(':WFMP:') || (head.includes('NR_PT') && head.includes('CURVE #')));
}

function parseTektronixIsf(buffer) {
  const u8 = new Uint8Array(buffer);
  const dv = new DataView(buffer);

  // Locate "CURVE #" marker in ASCII header
  const scanLimit = Math.min(u8.length, 4096);
  const headStr = String.fromCharCode.apply(null, u8.subarray(0, scanLimit));
  const curvePos = headStr.indexOf('CURVE #');
  if (curvePos < 0) throw new Error('Tektronix .isf 中未找到 CURVE # 数据段');

  const headerPart = headStr.slice(0, curvePos);
  const meta = {};
  for (const token of headerPart.split(';')) {
    const trimmed = token.trim();
    if (!trimmed) continue;
    const sp = trimmed.indexOf(' ');
    if (sp < 0) continue;
    let key = trimmed.slice(0, sp).trim().toUpperCase();
    // Strip leading ":WFMPRE:" or ":WFMP:" prefix
    const lastColon = key.lastIndexOf(':');
    if (lastColon >= 0) key = key.slice(lastColon + 1);
    const val = trimmed.slice(sp + 1).trim().replace(/^"|"$/g, '');
    meta[key] = val;
  }

  const hashPos = curvePos + 6; // index of '#'
  const numDigits = parseInt(String.fromCharCode(u8[hashPos + 1]), 10);
  if (!Number.isInteger(numDigits) || numDigits < 1 || numDigits > 9) {
    throw new Error('Tektronix .isf CURVE 长度前缀无效');
  }
  const lenStr = String.fromCharCode.apply(null, u8.subarray(hashPos + 2, hashPos + 2 + numDigits));
  const byteLen = parseInt(lenStr, 10);
  const dataStart = hashPos + 2 + numDigits;

  const bytNr = parseInt(meta.BYT_NR || '2', 10) || 2;
  const littleEndian = (meta.BYT_OR || 'MSB').toUpperCase() === 'LSB';
  const isUnsigned = (meta.BN_FMT || 'RI').toUpperCase() === 'RP';
  const xIncr = parseFloat(meta.XINCR) || 1e-6;
  const xZero = parseFloat(meta.XZERO) || 0;
  const yMult = parseFloat(meta.YMULT) || 1.0;
  const yZero = parseFloat(meta.YZERO) || 0.0;
  const yOff = parseFloat(meta.YOFF) || 0.0;
  const yUnit = (meta.YUNIT || 'V').replace(/^"|"$/g, '') || 'V';
  const wfid = meta.WFID || '';
  const chName = (wfid.split(',')[0] || 'CH1').trim() || 'CH1';

  const availBytes = Math.min(byteLen, buffer.byteLength - dataStart);
  const nPts = Math.floor(availBytes / bytNr);
  if (nPts <= 0) throw new Error('Tektronix .isf 采样点数为 0');

  const samples = new Float32Array(nPts);
  for (let i = 0; i < nPts; i++) {
    let raw;
    if (bytNr === 1) {
      raw = isUnsigned ? u8[dataStart + i] : dv.getInt8(dataStart + i);
    } else if (bytNr === 2) {
      raw = isUnsigned ? dv.getUint16(dataStart + i * 2, littleEndian) : dv.getInt16(dataStart + i * 2, littleEndian);
    } else if (bytNr === 4) {
      raw = dv.getFloat32(dataStart + i * 4, littleEndian);
    } else {
      raw = dv.getInt16(dataStart + i * 2, littleEndian);
    }
    samples[i] = yZero + yMult * (raw - yOff);
  }

  const st = computeStatsFromArray(samples);
  return normalizeWaveform({
    format: { name: 'Tek ISF', desc: 'Tektronix .isf 内部存储格式' },
    parserId: 'tektronix-isf',
    model: 'Tektronix',
    serial: null,
    date: null,
    time: null,
    fileSize: buffer.byteLength,
    sampleInterval: xIncr,
    tOrigin: xZero,
    supportsBinaryCrop: false,
    supportsOutlierFilter: false,
    channels: [{
      name: chName,
      chNumber: 1,
      unit: yUnit,
      kind: 'analog',
      scale: 1,
      offset: 0,
      samples,
      min: st.min,
      max: st.max,
      mean: st.mean,
      std: st.std,
      xIncrement: xIncr,
      sampleInterval: xIncr,
      enabled: true,
    }],
  });
}

function isTektronixWfm(buffer) {
  if (!buffer || buffer.byteLength < 838) return false;
  const dv = new DataView(buffer);
  const bom = dv.getUint16(0, true);
  if (bom !== 0x0F0F && bom !== 0xF0F0) return false;
  const ver = readAsciiString(new Uint8Array(buffer, 2, 8), 0, 8);
  return ver.startsWith(':WFM#00');
}

function parseTektronixWfm(buffer) {
  const dv = new DataView(buffer);
  const u8 = new Uint8Array(buffer);
  const le = dv.getUint16(0, true) === 0x0F0F;
  const ver = readAsciiString(u8, 2, 8); // e.g. ":WFM#003"
  const numBytesPerPoint = u8[15] || 2;
  const byteOffsetToCurve = dv.getInt32(16, le);
  const label = readAsciiString(u8, 40, 32) || 'CH1';

  // Explicit dimension 1 (vertical) starts around offset 168 in WFM#001/002/003
  const dim1Off = 168;
  const yScale = dv.getFloat64(dim1Off, le);
  const yOffset = dv.getFloat64(dim1Off + 8, le);
  const yUnit = readAsciiString(u8, dim1Off + 20, 20) || 'V';
  const formatCode = dv.getInt32(dim1Off + 72, le); // 0=int16, 1=int32, 2=uint32, 3=uint64, 4=fp32, 5=fp64, 6=uint8, 7=int8

  // Implicit dimension 1 (horizontal time) starts at offset 488
  const imp1Off = 488;
  const xScale = dv.getFloat64(imp1Off, le);
  const xOffset = dv.getFloat64(imp1Off + 8, le);
  const dimSize = dv.getUint32(imp1Off + 16, le);

  const startOff = (byteOffsetToCurve >= 512 && byteOffsetToCurve < buffer.byteLength) ? byteOffsetToCurve : 838;
  const nAvail = Math.min(
    dimSize > 0 ? dimSize : Infinity,
    Math.floor((buffer.byteLength - startOff) / numBytesPerPoint)
  );
  if (nAvail <= 0) throw new Error('Tektronix .wfm 中无有效采样点');

  const samples = new Float32Array(nAvail);
  const useScale = Number.isFinite(yScale) && yScale !== 0 ? yScale : 1;
  const useOff = Number.isFinite(yOffset) ? yOffset : 0;

  for (let i = 0; i < nAvail; i++) {
    let raw;
    if (formatCode === 4 || (numBytesPerPoint === 4 && formatCode !== 1 && formatCode !== 2)) {
      raw = dv.getFloat32(startOff + i * 4, le);
      samples[i] = raw;
    } else if (numBytesPerPoint === 1) {
      raw = formatCode === 6 ? u8[startOff + i] : dv.getInt8(startOff + i);
      samples[i] = raw * useScale + useOff;
    } else if (numBytesPerPoint === 2) {
      raw = dv.getInt16(startOff + i * 2, le);
      samples[i] = raw * useScale + useOff;
    } else {
      raw = dv.getInt32(startOff + i * 4, le);
      samples[i] = raw * useScale + useOff;
    }
  }

  const dt = (Number.isFinite(xScale) && xScale > 0) ? xScale : 1e-6;
  const st = computeStatsFromArray(samples);
  return normalizeWaveform({
    format: { name: ver.replace(':', ''), desc: 'Tektronix .wfm 波形文件' },
    parserId: 'tektronix-wfm',
    model: 'Tektronix',
    serial: null,
    date: null,
    time: null,
    fileSize: buffer.byteLength,
    sampleInterval: dt,
    tOrigin: Number.isFinite(xOffset) ? xOffset : 0,
    supportsBinaryCrop: false,
    supportsOutlierFilter: false,
    channels: [{
      name: label,
      chNumber: 1,
      unit: yUnit,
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
